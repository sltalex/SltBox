<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

function pet_pickup_catalog(): array {
    return ['power-star'=>5,'coin-spin'=>10,'gem-spin'=>15,'crystal-shard'=>20];
}

/** Called only on a visit's active -> returned transition under the social transaction. */
function pet_visit_return_chest(PDO $db, array $visit, int $returnedAt): void {
    if ($visit['kind']!=='visit' || $visit['status']!=='active') return;
    $marker=pets_query($db,'SELECT return_chest_id FROM pet_sessions WHERE id=?',[$visit['id']])->fetchColumn();
    if (is_string($marker) && $marker!=='') return;
    $id=pet_queue_return_chest($db,$visit['sender'],$returnedAt);
    pets_query($db,'UPDATE pet_sessions SET return_chest_id=? WHERE id=?',[$id,$visit['id']]);
}

function pet_queue_return_chest(PDO $db, string $user, int $returnedAt): string {
    $id=auth_random_id();
    // Slot 255 queues a chest if all desktop positions are occupied. It appears when one frees up.
    pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',
        [$id,$user,'chest-open',255,$returnedAt,$returnedAt+10800]);
    return $id;
}

/** Called inside the existing pet transaction and social lock. No offline backfill. */
function pet_pickups_state(PDO $db, string $id, array $care, int $now, ?callable $random=null): array {
    $unlocked=(int)$care['level']>=7;
    $next=(int)pets_query($db,'SELECT pickup_next_at FROM pet_care WHERE user_id=?',[$id])->fetchColumn();
    $random??=static fn(int $min,int $max): int=>random_int($min,$max);
    // Apply the new lifetime to previously spawned drops as well.
    pets_query($db,'UPDATE pet_desktop_pickups SET expires_at=spawned_at+10800 WHERE user_id=? AND expires_at>spawned_at+10800',[$id]);
    pets_query($db,'DELETE FROM pet_desktop_pickups WHERE user_id=? AND expires_at<=?',[$id,$now]);
    // Assign waiting return chests before optional random drops, preserving every visit reward.
    $used=pets_query($db,'SELECT slot FROM pet_desktop_pickups WHERE user_id=? AND collected_at IS NULL AND expires_at>? AND slot<12',[$id,$now])->fetchAll(PDO::FETCH_COLUMN);
    $free=array_values(array_diff(range(0,11),array_map('intval',$used)));
    $waiting=pets_query($db,"SELECT id FROM pet_desktop_pickups WHERE user_id=? AND kind='chest-open' AND collected_at IS NULL AND expires_at>? AND slot=255 ORDER BY spawned_at,id",[$id,$now])->fetchAll(PDO::FETCH_COLUMN);
    foreach($waiting as $chest) {
        if (!$free) break;
        $index=$random(0,count($free)-1);$slot=$free[$index];array_splice($free,$index,1);
        pets_query($db,'UPDATE pet_desktop_pickups SET slot=? WHERE id=?',[$slot,$chest]);
    }
    if ($unlocked && $next>$now+1200) $next=$now+1200;
    if ($unlocked && ($next===0 || $next<=$now)) {
        if ($next>0 && $random(0,1)===1) {
            $used=pets_query($db,'SELECT slot FROM pet_desktop_pickups WHERE user_id=? AND collected_at IS NULL AND expires_at>?',[$id,$now])->fetchAll(PDO::FETCH_COLUMN);
            $free=array_values(array_diff(range(0,11),array_map('intval',$used)));
            if ($free) {
                $types=array_keys(pet_pickup_catalog());$kind=$types[$random(0,3)];
                pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',
                    [auth_random_id(),$id,$kind,$free[$random(0,count($free)-1)],$now,$now+10800]);
            }
        }
        $next=$now+1200;
        pets_query($db,'UPDATE pet_care SET pickup_next_at=? WHERE user_id=?',[$next,$id]);
    }
    else if ($unlocked) pets_query($db,'UPDATE pet_care SET pickup_next_at=? WHERE user_id=? AND pickup_next_at<>?',[$next,$id,$next]);
    $items=pets_query($db,"SELECT id,kind,slot,spawned_at,expires_at FROM pet_desktop_pickups WHERE user_id=? AND collected_at IS NULL AND expires_at>? AND slot<12".
        ($unlocked?'':" AND kind='chest-open'").' ORDER BY spawned_at,id',[$id,$now])->fetchAll(PDO::FETCH_ASSOC);
    foreach ($items as &$item) {
        foreach (['slot','spawned_at','expires_at'] as $field) $item[$field]=(int)$item[$field];
        if ($item['kind']==='chest-open') { $item['coins_min']=10;$item['coins_max']=30; }
        else $item['coins']=pet_pickup_catalog()[$item['kind']];
    }
    unset($item);
    return ['unlocked'=>$unlocked,'next_spawn_at'=>$unlocked?$next:0,'items'=>$items];
}

function pet_collect_pickup(PDO $db, string $id, array $body, int $now): void {
    $care=pet_care_ensure($db,$id,$now);
    $pickup=$body['pickup']??null;
    if (!is_string($pickup) || !preg_match('/\A[a-f0-9]{32}\z/',$pickup)) pets_error('物品编号无效。');
    $row=pets_query($db,'SELECT * FROM pet_desktop_pickups WHERE id=? AND user_id=?',[$pickup,$id])->fetch(PDO::FETCH_ASSOC);
    if (!$row) {
        if ((int)$care['experience']<300) pets_error('小猫达到 7 级后自动解锁随机宝物。',403);
        pets_error('物品不存在或已经消失。',404);
    }
    if ($row['kind']!=='chest-open' && (int)$care['experience']<300) pets_error('小猫达到 7 级后自动解锁随机宝物。',403);
    // A second device or a retry with a new operation number must not issue another grant.
    if ($row['collected_at']!==null) return;
    if (min((int)$row['expires_at'],(int)$row['spawned_at']+10800)<=$now) pets_error('物品已超过 3 小时，已经消失。',409);
    $coins=$row['kind']==='chest-open'?random_int(10,30):(pet_pickup_catalog()[$row['kind']]??0);
    if (!$coins) pets_error('物品类型无效。');
    $time=(new DateTimeImmutable('@'.$now))->setTimezone(new DateTimeZone('UTC'));
    $stamp=auth_sql_time($time);
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    pets_query($db,'INSERT INTO aquarium_profiles(user_id,scene_json,created_at,updated_at) VALUES(?,?,?,?) '.
        ($driver==='sqlite'?'ON CONFLICT(user_id) DO NOTHING':'ON DUPLICATE KEY UPDATE user_id=VALUES(user_id)'),[$id,'{}',$stamp,$stamp]);
    $wallet=pets_query($db,'SELECT initialized,coins FROM aquarium_profiles WHERE user_id=?'.($driver==='mysql'?' FOR UPDATE':''),[$id])->fetch(PDO::FETCH_ASSOC);
    if (!(bool)$wallet['initialized']) {
        $wallet['coins']=AQUARIUM_INITIAL_COINS;
        pets_query($db,'UPDATE aquarium_profiles SET initialized=1,coins=?,updated_at=? WHERE user_id=?',[AQUARIUM_INITIAL_COINS,$stamp,$id]);
        aquarium_record_wallet($db,$id,hash('sha256','pet-pickup-wallet-initialize'),AQUARIUM_INITIAL_COINS,AQUARIUM_INITIAL_COINS,'initial_grant',null,$time);
    }
    pets_query($db,'UPDATE aquarium_profiles SET coins=coins+?,updated_at=? WHERE user_id=?',[$coins,$stamp,$id]);
    aquarium_record_wallet($db,$id,hash('sha256','pet-pickup:'.$pickup),$coins,(int)$wallet['coins']+$coins,'pet_desktop_pickup','pet:'.$row['kind'],$time);
    pets_query($db,'UPDATE pet_desktop_pickups SET collected_at=?,reward_coins=? WHERE id=? AND user_id=?',[$now,$coins,$pickup,$id]);
}
