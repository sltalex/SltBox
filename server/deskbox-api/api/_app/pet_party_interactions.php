<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

const PET_PARTY_SYNC_LEAD_MS = 1300;
const PET_PARTY_PAIR_DURATION_MS = 18000;
const PET_PARTY_TOUCH_LIFETIME_MS = 5000;
const PET_PARTY_TOUCH_INTERVAL_MS = 350;
const PET_PARTY_YARN_FLIGHT_MS = 480;
const PET_PARTY_YARN_WAIT_MS = 10000;
const PET_PARTY_EMPTY_INTERACTIONS = ['pair'=>null,'touches'=>[],'props'=>[],'yarn'=>null];

function pet_party_interactions_available(PDO $db): bool {
    try {
        $db->query('SELECT state_json FROM pet_party_interactions WHERE 1=0');
        return true;
    } catch (PDOException $error) {
        if ($error->getCode()==='42S02' || str_contains($error->getMessage(),'no such table')) return false;
        throw $error;
    }
}

function pet_party_interactions_load(PDO $db, string $party): array {
    $json=pets_query($db,'SELECT state_json FROM pet_party_interactions WHERE party_id=?',[$party])->fetchColumn();
    return $json===false ? PET_PARTY_EMPTY_INTERACTIONS : json_decode($json,true,16,JSON_THROW_ON_ERROR);
}

/** Called inside the existing pet_social_lock transaction. */
function pet_party_interactions_save(PDO $db, string $party, array $before, array $state): void {
    if ($before===$state) return;
    if (!$state['pair'] && !$state['touches'] && !$state['props'] && !$state['yarn']) {
        pets_query($db,'DELETE FROM pet_party_interactions WHERE party_id=?',[$party]);
        return;
    }
    $json=json_encode($state,JSON_THROW_ON_ERROR);
    if ($before['pair'] || $before['touches'] || $before['props'] || $before['yarn']) {
        pets_query($db,'UPDATE pet_party_interactions SET state_json=? WHERE party_id=?',[$json,$party]);
    } else {
        pets_query($db,'INSERT INTO pet_party_interactions(party_id,state_json) VALUES(?,?)',[$party,$json]);
    }
}

function pet_party_wand_countdown_at_ms(int $nowMs): int {
    $now=intdiv($nowMs,1000);
    return (intdiv($now+PET_WAND_PARTY_COUNTDOWN_SECONDS,3600)*3600-PET_WAND_PARTY_COUNTDOWN_SECONDS)*1000;
}

function pet_party_wand_blocks_interactions(int $nowMs): bool {
    return $nowMs<pet_party_wand_countdown_at_ms($nowMs)+(PET_WAND_PARTY_COUNTDOWN_SECONDS+PET_WAND_PARTY_SECONDS)*1000;
}

/** The departed receiver's saved join time preserves the rotation through roster changes. */
function pet_party_yarn_next(array $roster, int $joinedAt, string $after): array {
    usort($roster,static fn(array $a,array $b): int => (int)$a['joined_at']<=>(int)$b['joined_at']
        ?: strcmp((string)$a['user_id'],(string)$b['user_id']));
    foreach ($roster as $member) {
        $joined=(int)$member['joined_at'];
        if ($joined>$joinedAt || ($joined===$joinedAt && strcmp((string)$member['user_id'],$after)>0)) return $member;
    }
    return $roster[0];
}

function pet_party_yarn_flight(string $id, int $turn, string $from, array $receiver, int $nowMs): array {
    $started=$nowMs+PET_PARTY_SYNC_LEAD_MS;
    $ready=$started+PET_PARTY_YARN_FLIGHT_MS;
    return ['id'=>$id,'turn'=>$turn,'from'=>$from,'to'=>(string)$receiver['user_id'],
        'to_joined_at'=>(int)$receiver['joined_at'],'started_ms'=>$started,'ready_ms'=>$ready,'expires_ms'=>$ready+PET_PARTY_YARN_WAIT_MS];
}

function pet_party_interactions_current(array $state, array $roster, int $nowMs, bool $wandAvailable): array {
    if (count($roster)<2) return PET_PARTY_EMPTY_INTERACTIONS;
    $members=array_column($roster,null,'user_id');
    $state['props']=array_intersect_key($state['props'],$members);
    if ($wandAvailable && pet_party_wand_blocks_interactions($nowMs)) {
        $state['pair']=$state['yarn']=null;
        $state['touches']=[];
        return $state;
    }

    $state['touches']=array_values(array_filter($state['touches'],static fn(array $touch): bool =>
        $touch['at_ms']>$nowMs-PET_PARTY_TOUCH_LIFETIME_MS && isset($members[$touch['actor']],$members[$touch['target']])));
    $pair=$state['pair'];
    if ($pair && (!isset($members[$pair['actor']],$members[$pair['target']])
        || !in_array($pair['kind']??null,['groom','fight','beside','cotype'],true)
        || ($pair['expires_ms']!==null && $pair['expires_ms']<=$nowMs)
        || ($wandAvailable && $pair['started_ms']<pet_party_wand_countdown_at_ms($nowMs)+PET_PARTY_SYNC_LEAD_MS))) {
        $state['pair']=null;
    }

    $yarn=$state['yarn'];
    if ($yarn && $yarn['expires_ms']<=$nowMs) {
        $state['yarn']=null;
    } elseif ($yarn && !isset($members[$yarn['to']])) {
        $receiver=pet_party_yarn_next($roster,$yarn['to_joined_at'],$yarn['to']);
        $state['yarn']=pet_party_yarn_flight($yarn['id'],$yarn['turn']+1,$yarn['to'],$receiver,$nowMs);
    }
    return $state;
}

function pet_party_interactions_leave(PDO $db, string $party, int $atMs): void {
    if (!pet_party_interactions_available($db)) return;
    $before=pet_party_interactions_load($db,$party);
    if (!$before['pair'] && !$before['touches'] && !$before['props'] && !$before['yarn']) return;
    pet_party_interactions_save($db,$party,$before,pet_party_interactions_current(
        $before,pet_party_rows($db,$party),$atMs,pet_wand_available($db)));
}

function pet_party_interactions_view(PDO $db, string $id, string $party, array $roster, int $nowMs, bool $wandAvailable): array {
    $before=pet_party_interactions_load($db,$party);
    $state=pet_party_interactions_current($before,$roster,$nowMs,$wandAvailable);
    pet_party_interactions_save($db,$party,$before,$state);
    $state['props']=(object)$state['props'];
    if ($state['yarn']) unset($state['yarn']['to_joined_at']);
    return $state+['server_ms'=>$nowMs,'yarn_owned'=>pet_quantity($db,$id,'wool_ball')>0];
}

function pet_party_interact(PDO $db, string $id, array $body, int $nowMs): void {
    if (!pet_party_interactions_available($db)) pets_error('聚会互动尚未开放。',409);
    $own=pet_party_member($db,$id);
    if (!$own || $own['party_id']!==($body['party']??null)) pets_error('小猫已离开这场聚会。',409);
    $party=$own['party_id'];
    $roster=pet_party_rows($db,$party);
    $members=array_column($roster,null,'user_id');
    $kind=$body['kind']??null;
    if (!is_string($kind)) pets_error('聚会互动无效。');
    $target=$body['target']??null;
    $mode=$body['mode']??null;
    $operation=$body['operation_id'];
    $wandAvailable=pet_wand_available($db);
    $before=pet_party_interactions_load($db,$party);
    $state=pet_party_interactions_current($before,$roster,$nowMs,$wandAvailable);
    if ($wandAvailable && pet_party_wand_blocks_interactions($nowMs) && $kind!=='prop') {
        pets_error('整点逗猫棒进行中。',409);
    }
    if (in_array($kind,['touch','pair'],true) && (!is_string($target) || $target===$id || !isset($members[$target]))) {
        pets_error('这只猫咪已离开聚会。',409);
    }
    switch ($kind) {
        case 'touch':
            $gesture=$body['gesture']??null;
            $petX=$body['pet_x']??0;
            if (!in_array($gesture,['head','chin','nose','pat','tail'],true) || (!is_int($petX) && !is_float($petX))
                || !is_finite($petX) || $petX< -1 || $petX>1) pets_error('摸猫动作无效。');
            foreach ($state['touches'] as $touch)
                if ($touch['actor']===$id && $touch['at_ms']>$nowMs-PET_PARTY_TOUCH_INTERVAL_MS) break 2;
            $state['touches'][]=['id'=>$operation,'kind'=>$gesture,'actor'=>$id,'target'=>$target,
                'pet_x'=>round((float)$petX,2),'at_ms'=>$nowMs];
            break;
        case 'pair':
            if (!in_array($mode,['groom','fight','beside','cotype'],true)) pets_error('双猫动作无效。');
            if ($state['pair'] || $state['yarn']) pets_error('请先结束本场正在进行的互动。',409);
            $started=$nowMs+PET_PARTY_SYNC_LEAD_MS;
            $state['pair']=['id'=>auth_random_id(),'kind'=>$mode,'actor'=>$id,'target'=>$target,'started_ms'=>$started,
                'expires_ms'=>in_array($mode,['beside','cotype'],true) ? null : $started+PET_PARTY_PAIR_DURATION_MS];
            break;
        case 'pair_end':
            $pairId=$body['pair']??null;
            if (!is_string($pairId)) pets_error('双猫互动编号无效。');
            $pair=$state['pair'];
            if (!$pair) break;
            if ($pair['actor']!==$id && $pair['target']!==$id) pets_error('仅两只参与互动的猫咪能结束。',403);
            if ($pair['id']!==$pairId) pets_error('当前双猫互动已变化。',409);
            $state['pair']=null;
            break;
        case 'prop':
            if (!in_array($mode,['none','cushion','book','scratcher'],true)) pets_error('陪伴道具无效。');
            if ($mode==='none') unset($state['props'][$id]);
            else $state['props'][$id]=$mode;
            break;
        case 'yarn_start':
            if (pet_quantity($db,$id,'wool_ball')<1) pets_error('请先在金币商店购买毛线球。',409);
            if ($state['pair'] || $state['yarn']) pets_error('请先结束本场正在进行的互动。',409);
            $receiver=pet_party_yarn_next($roster,(int)$own['joined_at'],$id);
            $state['yarn']=pet_party_yarn_flight(auth_random_id(),1,$id,$receiver,$nowMs);
            break;
        case 'yarn_pass':
            $yarn=$state['yarn'];
            if (!$yarn || $yarn['id']!==($body['ball']??null) || $yarn['turn']!==($body['turn']??null)
                || $yarn['to']!==$id || $nowMs<$yarn['ready_ms']) pets_error('毛线球还未到你的小猫，或已传出。',409);
            $receiver=pet_party_yarn_next($roster,(int)$own['joined_at'],$id);
            $state['yarn']=pet_party_yarn_flight($yarn['id'],$yarn['turn']+1,$id,$receiver,$nowMs);
            break;
        default:
            pets_error('聚会互动无效。');
    }
    pet_party_interactions_save($db,$party,$before,$state);
}
