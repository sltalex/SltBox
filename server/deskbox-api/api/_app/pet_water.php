<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }
require_once __DIR__ . '/pet_water_extended.php';

const PET_WATER_NUDGE_LIFETIME = 7 * 86400;
const PET_WATER_SNOOZE_SECONDS = 15 * 60;

function pet_water_available(PDO $db): bool {
    try {
        $db->query('SELECT n.snoozed_until,n.ignored_at,p.user_id,e.entry_id FROM pet_water_nudges n
            CROSS JOIN pet_water_preferences p CROSS JOIN pet_water_entries e WHERE 1=0');
        return true;
    } catch (PDOException $error) {
        if (in_array($error->getCode(), ['42S02','42S22'], true) ||
            str_contains($error->getMessage(), 'no such table') || str_contains($error->getMessage(), 'no such column')) return false;
        throw $error;
    }
}

function pet_water_prefs(PDO $db, string $user): ?array {
    $json = pets_query($db, 'SELECT prefs_json FROM pet_water_preferences WHERE user_id=?', [$user])->fetchColumn();
    return $json === false ? null : json_decode($json, true, 16, JSON_THROW_ON_ERROR);
}

function pet_water_update_prefs(PDO $db, string $user, mixed $patch, bool $seed = false, ?string $goalDay = null): void {
    if ($patch instanceof stdClass) $patch = get_object_vars($patch);
    if (!is_array($patch)) pets_error('喝水设置无效。');
    $current = pet_water_prefs($db, $user);
    if ($seed && $current !== null) return;
    $defaults = ['goalMl'=>2000, 'cupMl'=>250, 'intervalMin'=>45, 'reminderEnabled'=>true, 'allowNudges'=>true,
        'quietStart'=>'23:00', 'quietEnd'=>'08:00'];
    $bounds = ['goalMl'=>[500,6000], 'cupMl'=>[50,1000], 'intervalMin'=>[10,240]];
    foreach ($patch as $key => $value) {
        if (!array_key_exists($key, $defaults)) pets_error('未知喝水设置。');
        if (isset($bounds[$key])) {
            if (!is_int($value) || $value < $bounds[$key][0] || $value > $bounds[$key][1]) pets_error('喝水设置超出范围。');
        } elseif (in_array($key,['quietStart','quietEnd'],true)) {
            if (!pet_water_time($value)) pets_error('免打扰时间无效。');
        } elseif (!is_bool($value)) pets_error('喝水设置无效。');
    }
    if ($goalDay!==null && isset($patch['goalMl'])) {
        $previous = $current['goalMl'] ?? $defaults['goalMl'];
        pet_water_record_goal($db,$user,$goalDay,$seed?$patch['goalMl']:$previous,$patch['goalMl']);
    }
    $json = json_encode(array_replace($defaults, $current ?? [], $patch), JSON_THROW_ON_ERROR);
    if ($current === null) pets_query($db, 'INSERT INTO pet_water_preferences (user_id,prefs_json) VALUES(?,?)', [$user,$json]);
    else pets_query($db, 'UPDATE pet_water_preferences SET prefs_json=? WHERE user_id=?', [$json,$user]);
}

function pet_water_id(mixed $id): bool {
    return is_string($id) && preg_match('/\A[a-f0-9]{32}\z/', $id) === 1;
}

function pet_water_date(mixed $day): bool {
    if (!is_string($day) || !preg_match('/\A(\d{4})-(\d{2})-(\d{2})\z/', $day, $m)) return false;
    return checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}

function pet_water_time(mixed $time): bool {
    return is_string($time) && preg_match('/\A(?:[01]\d|2[0-3]):[0-5]\d\z/', $time) === 1;
}

function pet_water_check_entry(mixed $entry, int $now): array {
    if ($entry instanceof stdClass) $entry = get_object_vars($entry);
    if (!is_array($entry) || !pet_water_id($entry['id'] ?? null) || !pet_water_date($entry['day'] ?? null) ||
        !pet_water_time($entry['t'] ?? null) || !is_int($entry['ml'] ?? null) || $entry['ml'] < 1 || $entry['ml'] > 20000)
        pets_error('饮水记录无效。');
    if ($entry['day'] > gmdate('Y-m-d', $now+86400) || $entry['day'] < gmdate('Y-m-d', $now-86400*366))
        pets_error('饮水记录日期超出范围。');
    return $entry;
}

function pet_water_insert(PDO $db, string $user, mixed $entry, int $now): bool {
    $entry = pet_water_check_entry($entry,$now);
    $existing = pets_query($db, 'SELECT 1 FROM pet_water_entries WHERE user_id=? AND entry_id=?', [$user,$entry['id']])->fetchColumn();
    if ($existing !== false) return false;
    $count = (int)pets_query($db, 'SELECT COUNT(*) FROM pet_water_entries WHERE user_id=? AND local_day=? AND ml>0', [$user,$entry['day']])->fetchColumn();
    if ($count >= 100) pets_error('单日饮水记录已达到上限。', 409);
    $recordedAt = $entry['at'] ?? $now * 1000;
    if (!is_int($recordedAt) || $recordedAt < 0 || $recordedAt > ($now+300)*1000) $recordedAt = $now*1000;
    pets_query($db, 'INSERT INTO pet_water_entries(user_id,entry_id,local_day,local_time,ml,recorded_at) VALUES(?,?,?,?,?,?)',
        [$user,$entry['id'],$entry['day'],$entry['t'],$entry['ml'],$recordedAt]);
    return true;
}

function pet_water_send_nudge(PDO $db, string $user, string $target, int $now): void {
    if (!pet_water_available($db)) pets_error('喝水提醒服务尚未就绪。', 503);
    if ((pet_water_prefs($db, $target)['allowNudges'] ?? true) !== true) pets_error('对方已关闭接收喝水提醒。', 409);
    if (pets_query($db,'SELECT id FROM pet_water_nudges WHERE sender=? AND recipient=? AND created_at>?',[$user,$target,$now-86400])->fetchColumn() !== false)
        pets_error('过去 24 小时内已提醒过这只猫。',429);
    if ((int)pets_query($db,'SELECT COUNT(*) FROM pet_water_nudges WHERE sender=? AND created_at>?',[$user,$now-86400])->fetchColumn() >= 5)
        pets_error('过去 24 小时内已发出 5 次喝水提醒。',429);
    pets_query($db, 'INSERT INTO pet_water_nudges(id,sender,recipient,created_at) VALUES(?,?,?,?)',[auth_random_id(),$user,$target,$now]);
    pet_event($db,$user,$target,'water_nudge',$now);
}

function pet_water_open_nudge(PDO $db, string $user, mixed $id, int $now): array {
    if (!pet_water_id($id)) pets_error('提醒编号无效。');
    $row = pets_query($db, 'SELECT id,sender,created_at FROM pet_water_nudges
        WHERE id=? AND recipient=? AND replied_at IS NULL AND ignored_at IS NULL AND created_at>?',
        [$id,$user,$now-PET_WATER_NUDGE_LIFETIME])->fetch(PDO::FETCH_ASSOC);
    if (!$row) pets_error('这条提醒已处理、已过期或不属于你。',409);
    return $row;
}

function pet_water_apply(PDO $db, string $user, array $op, int $now, string $today, bool $extended): void {
    switch ($op['kind'] ?? '') {
        case 'prefs':
            pet_water_update_prefs($db,$user,$op['prefs'] ?? null,false,$extended?$today:null);
            return;
        case 'seed':
            $entries = $op['entries'] ?? null;
            if (!is_array($entries) || count($entries)>600) pets_error('旧饮水记录无效。');
            pet_water_update_prefs($db,$user,$op['prefs'] ?? [],true,$extended?$today:null);
            foreach ($entries as $entry) pet_water_insert($db,$user,$entry,$now);
            return;
        case 'edit':
            pet_water_require_extended($extended);
            $entry=pet_water_check_entry($op['entry']??null,$now);
            $day=pets_query($db,'SELECT local_day FROM pet_water_entries WHERE user_id=? AND entry_id=? AND ml>0',[$user,$entry['id']])->fetchColumn();
            if ($day===false || $day!==$entry['day']) pets_error('这条饮水记录已删除或日期不匹配。',409);
            pets_query($db,'UPDATE pet_water_entries SET local_time=?,ml=? WHERE user_id=? AND entry_id=?',
                [$entry['t'],$entry['ml'],$user,$entry['id']]);
            return;
        case 'group_create':
        case 'group_join':
            pets_error('所有猫咪已自动加入一起喝水。',409);
        case 'clink':
            pet_water_require_extended($extended);
            pet_water_clink($db,$user,$op,$now);
            return;
        case 'add':
            $entry = $op['entry'] ?? null;
            if ($entry instanceof stdClass) $entry = get_object_vars($entry);
            $nudge = $op['nudge'] ?? null;
            $sender = false;
            if ($nudge !== null) {
                $sender = pet_water_open_nudge($db,$user,$nudge,$now)['sender'];
                if (($entry['id'] ?? null) !== $op['id'] || ($entry['ml'] ?? 0)>1000) pets_error('请用新的一杯回复。');
            }
            $inserted = pet_water_insert($db,$user,$entry,$now);
            if ($sender!==false) {
                if (!$inserted) pets_error('请用新的一杯回复。',409);
                pets_query($db,'UPDATE pet_water_nudges SET replied_at=? WHERE id=? AND recipient=?',[$now,$nudge,$user]);
                pet_event($db,$user,$sender,'water_reply',$now);
            }
            return;
        case 'handle_nudge':
            $nudge = pet_water_open_nudge($db,$user,$op['nudge'] ?? null,$now);
            switch ($op['decision'] ?? '') {
                case 'snooze':
                    $until = $op['until'] ?? null;
                    if (!is_int($until) || $until <= 0 || $until > $now + PET_WATER_SNOOZE_SECONDS + 120)
                        pets_error('稍后提醒时间无效。');
                    $until = min((int)$nudge['created_at'] + PET_WATER_NUDGE_LIFETIME,$now + PET_WATER_SNOOZE_SECONDS,$until);
                    pets_query($db,'UPDATE pet_water_nudges SET snoozed_until=? WHERE id=? AND recipient=?',[$until,$nudge['id'],$user]);
                    return;
                case 'ignore':
                    pets_query($db,'UPDATE pet_water_nudges SET ignored_at=? WHERE id=? AND recipient=?',[$now,$nudge['id'],$user]);
                    return;
                default: pets_error('未知喝水提醒操作。');
            }
        case 'remove':
            $ids = $op['ids'] ?? null;
            if (!is_array($ids) || count($ids)>1500) pets_error('饮水删除请求无效。');
            foreach ($ids as $id) if (!pet_water_id($id)) pets_error('饮水记录编号无效。');
            foreach (array_chunk($ids,200) as $chunk) {
                $params = implode(',', array_fill(0,count($chunk),'?'));
                pets_query($db,"UPDATE pet_water_entries SET ml=0,local_time='00:00',recorded_at=0 WHERE user_id=? AND entry_id IN ($params)",[$user,...$chunk]);
            }
            return;
        default: pets_error('未知饮水操作。');
    }
}

function pet_water_sync(PDO $db, string $user, array $body, int $now): array {
    if (($body['owner'] ?? null) !== $user) pets_error('Box 账号已变化，请重新同步。',403);
    $ops = $body['ops'] ?? [];
    if (!is_array($ops) || !array_is_list($ops) || count($ops)>24) pets_error('饮水同步请求无效。');
    if (!pet_water_available($db)) pets_error('喝水同步服务尚未就绪。',503);
    $today=pet_water_today($body['today']??null,$now);
    $extended=pet_water_extended($db);
    $version=$body['version']??null;
    $withExtras=$extended && in_array($version,[2,3,4],true);
    $db->beginTransaction();
    try {
        pets_query($db,'SELECT id FROM pet_social_lock WHERE id=1'.($db->getAttribute(PDO::ATTR_DRIVER_NAME)==='sqlite'?'':' FOR UPDATE'))->fetchColumn();
        $ack=[]; $errors=[];
        foreach ($ops as $op) {
            if ($op instanceof stdClass) $op = get_object_vars($op);
            if (!is_array($op) || !pet_water_id($op['id'] ?? null)) pets_error('饮水操作编号无效。');
            $id=$op['id'];
            $key='water-'.$id;
            $hash=hash('sha256',json_encode($op,JSON_THROW_ON_ERROR));
            $old=pets_query($db,'SELECT body_hash FROM pet_operations WHERE user_id=? AND operation_id=?',[$user,$key])->fetchColumn();
            if ($old!==false) {
                if ($old!==$hash) $errors[$id]='饮水操作编号已使用。';
            } else {
                $db->exec('SAVEPOINT water_op');
                try {
                    pet_water_apply($db,$user,$op,$now,$today,$extended);
                    pets_query($db,'INSERT INTO pet_operations VALUES(?,?,?,?)',[$user,$key,$hash,$now]);
                } catch (ApiError $error) {
                    $db->exec('ROLLBACK TO SAVEPOINT water_op');
                    $errors[$id]=$error->getMessage();
                }
                $db->exec('RELEASE SAVEPOINT water_op');
            }
            $ack[]=$id;
        }
        $prefs=pet_water_prefs($db,$user);
        $recent=pet_water_day_shift($today,-13);
        $entries=pet_water_entries($db,$user,$recent,$today);
        $inbox=($prefs['allowNudges'] ?? true) ? pets_query($db,'SELECT n.id,p.name AS sender_name,n.created_at,n.snoozed_until
            FROM pet_water_nudges n JOIN pet_profiles p ON p.user_id=n.sender
            WHERE n.recipient=? AND n.replied_at IS NULL AND n.ignored_at IS NULL AND n.created_at>?
            ORDER BY n.created_at DESC,n.id DESC LIMIT 30',[$user,$now-PET_WATER_NUDGE_LIFETIME])->fetchAll(PDO::FETCH_ASSOC) : [];
        $nudges=array_map(static fn(array $nudge): array => [
            'id'=>$nudge['id'],'sender_name'=>$nudge['sender_name'],'created_at'=>(int)$nudge['created_at'],
            'expires_at'=>(int)$nudge['created_at']+PET_WATER_NUDGE_LIFETIME,'snoozed_until'=>(int)$nudge['snoozed_until'],
        ],$inbox);
        $outbox=pets_query($db,'SELECT n.id,u.username,p.name,n.created_at,n.replied_at,n.ignored_at
            FROM pet_water_nudges n JOIN auth_users u ON n.recipient=u.id LEFT JOIN pet_profiles p ON n.recipient=p.user_id
            WHERE n.sender=? AND n.created_at>? ORDER BY n.created_at DESC,n.id DESC LIMIT 50',
            [$user,$now-30*86400])->fetchAll(PDO::FETCH_ASSOC);
        $sent=array_map(static fn(array $nudge): array => [
            'id'=>$nudge['id'],'recipient_name'=>$nudge['name'] ?? $nudge['username'],'created_at'=>(int)$nudge['created_at'],
            'expires_at'=>(int)$nudge['created_at']+PET_WATER_NUDGE_LIFETIME,
            'status'=>$nudge['replied_at']!==null ? 'replied' : ($nudge['ignored_at']!==null ? 'ignored' :
                ((int)$nudge['created_at']+PET_WATER_NUDGE_LIFETIME <= $now ? 'expired' : 'pending')),
        ],$outbox);
        $result=['prefs'=>$prefs,'entries'=>$entries,'nudges'=>$nudges,'sent'=>$sent,'ack'=>$ack,'errors'=>(object)$errors];
        if ($withExtras) {
            $goal=(int)($prefs['goalMl']??2000);
            $result['goals']=pet_water_goals($db,$user,$recent,$today,$goal);
            try {
                $result['ledger']=pet_water_ledger($db,$user,$body['ledger']??null,$today,$goal);
            } catch (ApiError $error) {
                $request=(array)($body['ledger']??[]);
                $result['ledger_error']=['id'=>pet_water_id($request['id']??null)?$request['id']:'','message'=>$error->getMessage()];
            }
            $result['visits']=pet_water_visits($db,$user,$now);
        }
        $db->commit();
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
    if ($withExtras) {
        // The shared read does not need to hold the social write lock.
        $chinaToday=gmdate('Y-m-d',$now+8*3600);
        if ($version===3) $result['community']=pet_water_community($db,$chinaToday);
        if ($version===4) $result['today_cats']=pet_water_today_cats($db,$user,$chinaToday);
    }
    return $result;
}
