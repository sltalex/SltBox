<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

function pet_sketch_slot(DateTimeImmutable $now): array
{
    $local = $now->setTimezone(new DateTimeZone('Asia/Shanghai'));
    $open = $local->setTime(11, 0);
    if ($local < $open) $open = $open->modify('-1 day');
    return [$open->format('Y-m-d'), $open->modify('+1 day')->getTimestamp()];
}

function pet_sketch_query(PDO $db, string $sql, array $args): PDOStatement
{
    $stmt = $db->prepare($sql);
    $stmt->execute($args);
    return $stmt;
}

function pet_sketch_error(string $message, int $status = 409): never
{
    throw new ApiError('pet_sketch_error', $message, $status);
}

function pet_sketch_drawing(mixed $strokes, bool $allowBlank = false): string
{
    if (!is_array($strokes) || !array_is_list($strokes) || count($strokes) > 240) pet_sketch_error('请画一张有效的画。', 422);
    $points = 0;
    $ink = false;
    foreach ($strokes as $stroke) {
        if (!is_array($stroke) || !array_is_list($stroke) || count($stroke) !== 3) pet_sketch_error('笔迹格式无效。', 422);
        [$color, $width, $path] = $stroke;
        if (!is_int($color) || $color < -1 || $color > 7 || !is_int($width) || $width < 0 || $width > 2 ||
            !is_array($path) || !array_is_list($path) || count($path) < 2 || count($path) % 2 !== 0) pet_sketch_error('笔迹格式无效。', 422);
        $ink = $ink || $color >= 0;
        $points += intdiv(count($path), 2);
        if ($points > 6000) pet_sketch_error('笔迹太多，请撤销一些笔画。', 422);
        foreach ($path as $coordinate) {
            if (!is_int($coordinate) || $coordinate < 0 || $coordinate > 1000) pet_sketch_error('笔迹坐标无效。', 422);
        }
    }
    if (!$ink && !$allowBlank) pet_sketch_error('请先画一些内容。', 422);
    return json_encode($strokes, JSON_THROW_ON_ERROR);
}

function pet_sketch_guess(mixed $text, bool $allowBlank = false): string
{
    $guess = is_string($text) ? preg_replace('/\A\s+|\s+\z/u', '', $text) : null;
    if ($guess === null || (!$allowBlank && $guess === '') || mb_strlen($guess) > 24)
        pet_sketch_error('请输入 1–24 个字的答案。', 422);
    return $guess;
}

function pet_sketch_finalize_at(array $row, int $end): int
{
    // Accept the client's in-flight draft after its controls lock at zero.
    return min($end, (int)$row['deadline'] + 2);
}

function pet_sketch_request(PDO $db, string $user, array $body, callable $clock): array
{
    $action = $body['action'] ?? '';
    if (!in_array($action, ['notice', 'state', 'claim', 'publish', 'guess', 'draft', 'podium'], true)) pet_sketch_error('接力操作无效。', 422);
    $mutation = in_array($action, ['claim', 'publish', 'guess'], true);
    $write = $mutation || $action === 'draft';
    $operation = $body['operation_id'] ?? '';
    if ($mutation && (!is_string($operation) || !preg_match('/\A[a-f0-9]{32}\z/', $operation)))
        pet_sketch_error('操作编号无效。', 422);
    $drawing = $action === 'publish' ? pet_sketch_drawing($body['strokes'] ?? null) : null;
    $guess = $action === 'guess' ? pet_sketch_guess($body['guess'] ?? null) : '';

    $mysql = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql';
    $now = $clock();
    [$day, $end] = pet_sketch_slot($now);
    if ($write && ($body['day'] ?? null) !== $day) pet_sketch_error('今日题目已更换，请重新领取。');
    if (!$write) pet_sketch_finish_closed($db, $day, $mysql);
    if ($action === 'podium') return pet_sketch_podium($db, $body['month'] ?? null, $now);
    $now = $now->getTimestamp();
    $db->beginTransaction();
    try {
        // Polling an existing day does not take the exclusive claim lock.
        $select = 'SELECT * FROM pet_sketch_days WHERE day=?';
        $row = !$write ? pet_sketch_query($db, $select, [$day])->fetch(PDO::FETCH_ASSOC) : false;
        if (!$row || ($row['holder'] !== null && $now >= pet_sketch_finalize_at($row, $end))) {
            $words = ['热气球', '长颈鹿', '红绿灯', '望远镜', '招财猫', '小雨伞', '摩天轮', '纸飞机', '电风扇', '向日葵',
                '海盗船', '毛线球', '大熊猫', '雪人', '风车', '灯塔', '北极熊', '荷包蛋', '啄木鸟', '蒲公英', '滑板车', '跷跷板',
                '蝴蝶结', '大提琴', '捕梦网', '小企鹅', '冰淇淋', '猫爬架', '莲花灯', '沙漏', '收音机', '荷花', '指南针', '邮筒'];
            // Acquire a write lock before reading claim state. A reader creating the day drops its read transaction first.
            if (!$write) {
                $db->rollBack();
                $db->beginTransaction();
            }
            $insert = $mysql
                ? 'INSERT INTO pet_sketch_days(day,answer) VALUES(?,?) ON DUPLICATE KEY UPDATE day=day'
                : 'INSERT OR IGNORE INTO pet_sketch_days(day,answer) VALUES(?,?)';
            pet_sketch_query($db, $insert, [$day, $words[array_rand($words)]]);
            $row = pet_sketch_query($db, $select . ($mysql ? ' FOR UPDATE' : ''), [$day])->fetch(PDO::FETCH_ASSOC);
            $now = $clock()->getTimestamp();
            if ($row['holder'] !== null && $now >= pet_sketch_finalize_at($row, $end)) {
                pet_sketch_finish_expired($db, $row);
                // A stale claim or retry must not roll back the automatic submission.
                $db->commit();
                return pet_sketch_request($db, $user, $body, $clock);
            }
        }
        if ($now >= $end) pet_sketch_error('今日题目已更换，请刷新。');
        if ($action === 'draft') {
            $result = pet_sketch_save_draft($db, $row, $user, $body);
            $db->commit();
            return $result;
        }
        $outcome = null;
        if ($mutation) {
            $hash = hash('sha256', json_encode($body, JSON_THROW_ON_ERROR));
            $key = [$day, $user, $operation];
            $saved = pet_sketch_query($db, 'SELECT request_hash,outcome FROM pet_sketch_operations WHERE day=? AND user_id=? AND operation_id=?', $key)->fetch(PDO::FETCH_ASSOC);
            if ($saved) {
                if ($saved['request_hash'] !== $hash) pet_sketch_error('操作编号已使用。');
                $outcome = $saved['outcome'];
            } else {
                $outcome = pet_sketch_apply($db, $row, $user, $body, $now, $end, $drawing, $guess);
                pet_sketch_query($db, 'INSERT INTO pet_sketch_operations(day,user_id,operation_id,request_hash,outcome) VALUES(?,?,?,?,?)', [...$key, $hash, $outcome]);
                $row = pet_sketch_query($db, $select, [$day])->fetch(PDO::FETCH_ASSOC);
            }
        }
        $state = ['day'=>$day, 'ends_at'=>$end, 'server_time'=>$now, 'turn'=>(int)$row['turn']];
        if ($action !== 'notice') $state += pet_sketch_view($db, $row, $user, $now);
        if ($outcome !== null) $state['outcome'] = $outcome;
        $db->commit();
        return $state;
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}

function pet_sketch_participated(PDO $db, string $day, string $user, int $turn): bool
{
    return pet_sketch_query($db, 'SELECT 1 FROM pet_sketch_drawings WHERE day=? AND user_id=? UNION ALL SELECT 1 FROM pet_sketch_guessers WHERE day=? AND user_id=?', [$day,$user,$day,$user])->fetchColumn() !== false
        || ($turn > 1 && pet_sketch_query($db, 'SELECT 1 FROM pet_sketch_first_readers WHERE day=? AND user_id=?', [$day,$user])->fetchColumn() !== false);
}

function pet_sketch_apply(PDO $db, array $row, string $user, array $body, int $now, int $end, ?string $drawing, string $guess): string
{
    $day = $row['day'];
    $turn = (int)$row['turn'];
    if ($turn > 6 || ($body['turn'] ?? null) !== $turn) pet_sketch_error('这一棒已变化，请刷新。');
    $held = $row['holder'] !== null;
    if ($body['action'] === 'claim') {
        if ($held && $row['holder'] === $user) return 'claimed';
        if ($held) pet_sketch_error('这一棒已被其他小猫领取。');
        if (pet_sketch_participated($db, $day, $user, $turn)) pet_sketch_error('你今天已经参加过了。');
        if ($turn === 1 && pet_sketch_query($db, 'SELECT 1 FROM pet_sketch_first_readers WHERE day=? AND user_id=?', [$day,$user])->fetchColumn() === false)
            pet_sketch_query($db, 'INSERT INTO pet_sketch_first_readers(day,user_id) VALUES(?,?)', [$day,$user]);
        if ($turn === 6) pet_sketch_query($db, 'INSERT INTO pet_sketch_guessers(day,user_id,name) VALUES(?,?,?)', [$day,$user,pet_sketch_name($db,$user)]);
        pet_sketch_query($db, 'UPDATE pet_sketch_days SET holder=?,lease=?,deadline=?,remaining=3,draft_json=NULL,draft_version=0 WHERE day=?', [$user,bin2hex(random_bytes(16)),min($end,$now+120),$day]);
        return 'claimed';
    }
    if (!$held || $row['holder'] !== $user || ($body['lease'] ?? null) !== $row['lease'] || $now >= (int)$row['deadline'])
        pet_sketch_error('领取已失效，请刷新。');
    if ($body['action'] === 'publish' && $turn <= 5) {
        pet_sketch_publish($db, $row, $drawing);
        return 'published';
    }
    if ($body['action'] !== 'guess' || $turn !== 6) pet_sketch_error('当前不能进行这个操作。');
    if ($guess === $row['answer']) {
        pet_sketch_win($db, $row);
        return 'correct';
    }
    $remaining = (int)$row['remaining'] - 1;
    if ($remaining > 0) {
        pet_sketch_query($db, 'UPDATE pet_sketch_days SET remaining=?,draft_json=NULL,draft_version=draft_version+1 WHERE day=?', [$remaining,$day]);
        return 'incorrect';
    }
    pet_sketch_release($db, $day, $turn);
    return 'exhausted';
}

function pet_sketch_save_draft(PDO $db, array $row, string $user, array $body): array
{
    $turn = (int)$row['turn'];
    if ($turn > 6 || ($body['turn'] ?? null) !== $turn || $row['holder'] !== $user || ($body['lease'] ?? null) !== $row['lease'])
        pet_sketch_error('领取已失效，请刷新。');
    $version = (int)$row['draft_version'];
    if (($body['draft_version'] ?? null) !== $version) return ['draft_version'=>$version, 'saved'=>false];
    $draft = $turn <= 5 ? pet_sketch_drawing($body['strokes'] ?? null, true)
        : json_encode(pet_sketch_guess($body['guess'] ?? null, true), JSON_THROW_ON_ERROR);
    pet_sketch_query($db, 'UPDATE pet_sketch_days SET draft_json=?,draft_version=draft_version+1 WHERE day=?', [$draft,$row['day']]);
    return ['draft_version'=>$version+1, 'saved'=>true];
}

function pet_sketch_release(PDO $db, string $day, int $turn): void
{
    pet_sketch_query($db, 'UPDATE pet_sketch_days SET turn=?,holder=NULL,lease=NULL,deadline=NULL,remaining=0,draft_json=NULL,draft_version=0 WHERE day=?', [$turn,$day]);
}

function pet_sketch_publish(PDO $db, array $row, string $drawing): void
{
    $user = $row['holder'];
    pet_sketch_query($db, 'INSERT INTO pet_sketch_drawings(day,turn,user_id,name,strokes) VALUES(?,?,?,?,?)',
        [$row['day'],$row['turn'],$user,pet_sketch_name($db,$user),$drawing]);
    pet_sketch_release($db, $row['day'], (int)$row['turn']+1);
}

function pet_sketch_win(PDO $db, array $row): void
{
    pet_sketch_query($db, 'UPDATE pet_sketch_guessers SET won=1 WHERE day=? AND user_id=?', [$row['day'],$row['holder']]);
    pet_sketch_release($db, $row['day'], 7);
}

function pet_sketch_finish_expired(PDO $db, array $row): void
{
    if ((int)$row['turn'] <= 5) pet_sketch_publish($db, $row, $row['draft_json'] ?? '[]');
    elseif ($row['draft_json'] !== null && json_decode($row['draft_json'], true, 16, JSON_THROW_ON_ERROR) === $row['answer'])
        pet_sketch_win($db, $row);
    else pet_sketch_release($db, $row['day'], 6);
}

function pet_sketch_finish_closed(PDO $db, string $currentDay, bool $mysql): void
{
    $pending = pet_sketch_query($db, 'SELECT day FROM pet_sketch_days WHERE day<? AND holder IS NOT NULL ORDER BY day', [$currentDay])->fetchAll(PDO::FETCH_COLUMN);
    if (!$pending) return;

    $db->beginTransaction();
    try {
        foreach ($pending as $day) {
            if (!$mysql) pet_sketch_query($db, 'UPDATE pet_sketch_days SET deadline=deadline WHERE day=?', [$day]);
            $row = pet_sketch_query($db, 'SELECT * FROM pet_sketch_days WHERE day=?' . ($mysql ? ' FOR UPDATE' : ''), [$day])->fetch(PDO::FETCH_ASSOC);
            if ($row && $row['holder'] !== null) pet_sketch_finish_expired($db, $row);
        }
        $db->commit();
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}

function pet_sketch_name(PDO $db, string $user): string
{
    return (string)pet_sketch_query($db, 'SELECT COALESCE(p.name,u.username) FROM auth_users u LEFT JOIN pet_profiles p ON p.user_id=u.id WHERE u.id=?', [$user])->fetchColumn();
}

function pet_sketch_podium(PDO $db, mixed $requestedMonth, DateTimeImmutable $now): array
{
    $current = $now->setTimezone(new DateTimeZone('Asia/Shanghai'))->modify('first day of this month');
    $month = $requestedMonth ?? $current->format('Y-m');
    if (!is_string($month) || !preg_match('/\A[2-9][0-9]{3}-(0[1-9]|1[0-2])\z/', $month) || $month > $current->format('Y-m'))
        pet_sketch_error('月份无效。', 422);
    $start = new DateTimeImmutable($month . '-01', $current->getTimezone());
    $range = [$start->format('Y-m-d'), $start->modify('+1 month')->format('Y-m-d')];
    $rows = pet_sketch_query($db, 'SELECT points.user_id,COUNT(*) AS score FROM (
        SELECT d.user_id,d.day FROM pet_sketch_drawings d JOIN pet_sketch_days r ON r.day=d.day
        WHERE r.turn=7 AND d.day>=? AND d.day<?
        UNION ALL SELECT user_id,day FROM pet_sketch_guessers WHERE won=1 AND day>=? AND day<?
        ) points JOIN auth_users u ON u.id=points.user_id GROUP BY points.user_id
        ORDER BY score DESC, MAX(points.day), points.user_id LIMIT 3', [...$range,...$range])->fetchAll(PDO::FETCH_ASSOC);
    $leaders = [];
    foreach ($rows as $index=>$row) $leaders[] = ['rank'=>$index+1,'name'=>pet_sketch_name($db,$row['user_id']),'score'=>(int)$row['score']];
    return ['month'=>$month,'current_month'=>$current->format('Y-m'),'leaders'=>$leaders];
}

function pet_sketch_view(PDO $db, array $row, string $user, int $now): array
{
    $day = $row['day'];
    $turn = (int)$row['turn'];
    $held = $row['holder'] !== null;
    $mine = $held && $row['holder'] === $user;
    $view = ['can_claim'=>!$held && $turn <= 6 && !pet_sketch_participated($db,$day,$user,$turn),
        'held_until'=>$held ? (int)$row['deadline'] : null,
        'score'=>(int)pet_sketch_query($db, 'SELECT COUNT(*) FROM pet_sketch_drawings d JOIN pet_sketch_days p ON p.day=d.day WHERE d.user_id=? AND p.turn=7', [$user])->fetchColumn()
            +(int)pet_sketch_query($db, 'SELECT COUNT(*) FROM pet_sketch_guessers WHERE user_id=? AND won=1', [$user])->fetchColumn()];
    if ($mine) {
        $view['lease'] = $row['lease'];
        $view['draft_version'] = (int)$row['draft_version'];
        if ($row['draft_json'] !== null) $view['draft'] = json_decode($row['draft_json'], true, 16, JSON_THROW_ON_ERROR);
        if ($turn === 1) $view['word'] = $row['answer'];
        else $view['reference'] = json_decode((string)pet_sketch_query($db, 'SELECT strokes FROM pet_sketch_drawings WHERE day=? AND turn=?', [$day,$turn-1])->fetchColumn(), true, 16, JSON_THROW_ON_ERROR);
        if ($turn === 6) {
            $view['letters'] = mb_strlen($row['answer']);
            $view['remaining'] = (int)$row['remaining'];
        }
    }
    if ($turn === 7) {
        $view['word'] = $row['answer'];
        $view['gallery'] = array_map(static fn($d) => ['name'=>$d['name'], 'strokes'=>json_decode($d['strokes'], true, 16, JSON_THROW_ON_ERROR)],
            pet_sketch_query($db, 'SELECT name,strokes FROM pet_sketch_drawings WHERE day=? ORDER BY turn', [$day])->fetchAll(PDO::FETCH_ASSOC));
        $view['winner'] = pet_sketch_query($db, 'SELECT name FROM pet_sketch_guessers WHERE day=? AND won=1', [$day])->fetchColumn();
    }
    return $view;
}
