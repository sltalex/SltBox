<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

function pet_water_extended(PDO $db): bool {
    try {
        $db->query('SELECT 1 FROM pet_water_goals CROSS JOIN pet_water_clinks WHERE 1=0')->closeCursor();
        return true;
    } catch (PDOException $error) {
        if ($error->getCode() === '42S02' || str_contains($error->getMessage(), 'no such table')) return false;
        throw $error;
    }
}

function pet_water_day_shift(string $day, int $days): string {
    return (new DateTimeImmutable($day, new DateTimeZone('UTC')))->modify($days.' days')->format('Y-m-d');
}

function pet_water_today(mixed $day, int $now): string {
    if (pet_water_date($day) && $day >= gmdate('Y-m-d', $now - 12*3600) && $day <= gmdate('Y-m-d', $now + 14*3600)) return $day;
    return gmdate('Y-m-d', $now + 8*3600);
}

function pet_water_require_extended(bool $extended): void {
    if (!$extended) pets_error('请等待喝水账本的数据库升级完成。',503);
}

function pet_water_record_goal(PDO $db, string $user, string $day, int $previous, int $goal): void {
    $baseline = '0001-01-01';
    $first = pets_query($db,'SELECT 1 FROM pet_water_goals WHERE user_id=? AND effective_day=?',[$user,$baseline])->fetchColumn();
    if ($first===false) pets_query($db,'INSERT INTO pet_water_goals VALUES(?,?,?)',[$user,$baseline,$previous]);
    $existing = pets_query($db,'SELECT goal_ml FROM pet_water_goals WHERE user_id=? AND effective_day=?',[$user,$day])->fetchColumn();
    if ($existing===false) pets_query($db,'INSERT INTO pet_water_goals VALUES(?,?,?)',[$user,$day,$goal]);
    else pets_query($db,'UPDATE pet_water_goals SET goal_ml=? WHERE user_id=? AND effective_day=?',[$goal,$user,$day]);
}

function pet_water_goals(PDO $db, string $user, string $from, string $to, int $fallback): array {
    $base = pets_query($db,'SELECT goal_ml FROM pet_water_goals WHERE user_id=? AND effective_day<=? ORDER BY effective_day DESC LIMIT 1',[$user,$from])->fetchColumn();
    $rows = pets_query($db,'SELECT effective_day,goal_ml FROM pet_water_goals WHERE user_id=? AND effective_day>? AND effective_day<=?',[$user,$from,$to])->fetchAll(PDO::FETCH_KEY_PAIR);
    $goals = [];
    $goal = $base===false ? $fallback : (int)$base;
    for ($day=$from; $day<=$to; $day=pet_water_day_shift($day,1)) {
        $goal = (int)($rows[$day] ?? $goal);
        $goals[$day] = $goal;
    }
    return $goals;
}

function pet_water_entries(PDO $db, string $user, string $from, string $to): array {
    $rows = pets_query($db,'SELECT entry_id,local_day,local_time,ml,recorded_at FROM pet_water_entries
        WHERE user_id=? AND local_day BETWEEN ? AND ? AND ml>0 ORDER BY local_day,local_time,recorded_at,entry_id',[$user,$from,$to])->fetchAll();
    return array_map(static fn(array $row): array => [
        'id'=>$row['entry_id'],'day'=>$row['local_day'],'t'=>$row['local_time'],'ml'=>(int)$row['ml'],'at'=>(int)$row['recorded_at'],
    ],$rows);
}

function pet_water_ledger(PDO $db, string $user, mixed $request, string $today, int $goal): ?array {
    if ($request === null) return null;
    if ($request instanceof stdClass) $request = get_object_vars($request);
    if (!is_array($request) || !pet_water_id($request['id']??null) || !pet_water_date($request['from']??null) ||
        !pet_water_date($request['to']??null)) pets_error('账本日期无效。');
    $from=$request['from']; $to=$request['to'];
    if ($from>$to || $to>$today || $from<pet_water_day_shift($today,-365) || $to>pet_water_day_shift($from,30))
        pets_error('每次可查询最近一年内连续最多 31 天的记录。');
    return ['id'=>$request['id'],'from'=>$from,'to'=>$to,
        'entries'=>pet_water_entries($db,$user,$from,$to),'goals'=>pet_water_goals($db,$user,$from,$to,$goal)];
}

function pet_water_community(PDO $db, string $today): array {
    $from=pet_water_day_shift($today,-6);
    $count=(int)pets_query($db,"SELECT COUNT(*) FROM pet_profiles p JOIN auth_users u ON u.id=p.user_id
        WHERE u.status='active'")->fetchColumn();
    $rows=pets_query($db,"SELECT totals.local_day,totals.ml,w.prefs_json,
        (SELECT g.goal_ml FROM pet_water_goals g
            WHERE g.user_id=totals.user_id AND g.effective_day<=totals.local_day
            ORDER BY g.effective_day DESC LIMIT 1) AS day_goal
        FROM (
            SELECT e.user_id,e.local_day,SUM(e.ml) AS ml FROM pet_profiles p
            JOIN auth_users u ON u.id=p.user_id AND u.status='active'
            JOIN pet_water_entries e ON e.user_id=p.user_id
            WHERE e.local_day BETWEEN ? AND ? AND e.ml>0
            GROUP BY e.user_id,e.local_day
        ) totals LEFT JOIN pet_water_preferences w ON w.user_id=totals.user_id",[$from,$today]);
    $met=[];
    while ($row=$rows->fetch()) {
        $goal=$row['day_goal'] ?? (json_decode($row['prefs_json']??'{}',true,16,JSON_THROW_ON_ERROR)['goalMl'] ?? 2000);
        if ((int)$row['ml'] >= (int)$goal) {
            $day=$row['local_day'];
            $met[$day]=($met[$day]??0)+1;
        }
    }
    $days=[];
    for ($day=$from; $day<=$today; $day=pet_water_day_shift($day,1)) {
        $days[]=['day'=>$day,'met'=>$met[$day]??0];
    }
    return ['cat_count'=>$count,'days'=>$days];
}

function pet_water_today_cats(PDO $db, string $user, string $today): array {
    $rows=pets_query($db,"SELECT p.name,SUM(e.ml) AS ml FROM pet_profiles p
        JOIN auth_users u ON u.id=p.user_id AND u.status='active'
        JOIN pet_water_entries e ON e.user_id=p.user_id
        WHERE e.local_day=? AND e.ml>0
          AND EXISTS (SELECT 1 FROM pet_profiles viewer WHERE viewer.user_id=?)
        GROUP BY p.user_id,p.name ORDER BY ml DESC,p.user_id",[$today,$user])->fetchAll();
    return ['day'=>$today,'cats'=>array_map(static fn(array $row):array=>[
        'name'=>$row['name'],'ml'=>(int)$row['ml'],
    ],$rows)];
}

function pet_water_visits(PDO $db, string $user, int $now): array {
    $visits = pets_query($db,"SELECT s.id,p.name FROM pet_sessions s
        JOIN pet_profiles p ON p.user_id=CASE WHEN s.sender=? THEN s.recipient ELSE s.sender END
        LEFT JOIN pet_water_clinks c ON c.session_id=s.id AND c.user_id=?
        WHERE (s.sender=? OR s.recipient=?) AND s.kind='visit' AND s.status='active' AND s.expires_at>? AND c.user_id IS NULL",
        [$user,$user,$user,$user,$now])->fetchAll();
    return $visits;
}

function pet_water_clink(PDO $db, string $user, array $op, int $now): void {
    $id=$op['session']??null;
    if (!pet_water_id($id)) pets_error('串门编号无效。');
    $visit=pets_query($db,"SELECT sender,recipient FROM pet_sessions WHERE id=? AND (sender=? OR recipient=?)
        AND kind='visit' AND status='active' AND expires_at>?",[$id,$user,$user,$now])->fetch();
    if (!$visit) pets_error('猫咪回家了，本次串门已经结束。',409);
    if (pets_query($db,'SELECT 1 FROM pet_water_clinks WHERE session_id=? AND user_id=?',[$id,$user])->fetchColumn()!==false)
        pets_error('这次串门已经碰过杯了。',409);
    $entry=$op['entry']??null;
    if ($entry instanceof stdClass) $entry=get_object_vars($entry);
    if (!is_array($entry) || ($entry['id']??null)!==$op['id'] || ($entry['ml']??0)>1000) pets_error('请用新的一杯碰杯。');
    if (!pet_water_insert($db,$user,$entry,$now)) pets_error('这杯已经记录过了。',409);
    pets_query($db,'INSERT INTO pet_water_clinks VALUES(?,?)',[$id,$user]);
    pet_event($db,$user,$visit['sender']===$user?$visit['recipient']:$visit['sender'],'water_clink',$now);
}
