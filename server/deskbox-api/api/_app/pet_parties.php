<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

const PET_PARTY_CAPACITY = 6;
const PET_PARTY_CHEST_SECONDS = 900;
const PET_PARTY_MOOD_SECONDS = 60;
const PET_PARTY_HUNGER_SECONDS = 180;

function pet_party_member(PDO $db, string $id): ?array {
    return pets_query($db,'SELECT * FROM pet_party_members WHERE user_id=?',[$id])->fetch(PDO::FETCH_ASSOC) ?: null;
}

function pet_party_rows(PDO $db, string $room): array {
    return pets_query($db,'SELECT m.*,c.hunger,c.mood FROM pet_party_members m JOIN pet_care c ON c.user_id=m.user_id WHERE m.party_id=? ORDER BY m.user_id',[$room])->fetchAll(PDO::FETCH_ASSOC);
}

function pet_party_return(PDO $db, array $member, int $atMs, bool $hungry = false): void {
    $at=intdiv($atMs,1000);
    $id=$member['user_id'];
    if (!pets_query($db,'DELETE FROM pet_party_members WHERE user_id=? AND party_id=?',[$id,$member['party_id']])->rowCount()) return;
    pet_party_interactions_leave($db,$member['party_id'],$atMs);
    pet_wand_finish_party($db,$member['party_id'],$at);
    pets_query($db,'DELETE FROM pet_input_activity WHERE user_id=?',[$id]);
    pets_query($db,'UPDATE pet_care SET updated_at=? WHERE user_id=?',[$at,$id]);
    if ($at-(int)$member['joined_at']>=PET_PARTY_CHEST_SECONDS) pet_queue_return_chest($db,$id,$at);
    pet_event($db,$id,$id,$hungry?'party_hungry':'party_home',$at);
}

/** Settle care through the exact time only one cat remained, even after a polling gap. */
function pet_party_tick(PDO $db, string $id, int $now): void {
    $own=pet_party_member($db,$id);
    if (!$own) return;
    $room=$own['party_id'];
    $rows=pet_party_rows($db,$room);
    if (count($rows)<2) {
        pet_party_return($db,$own,(int)$own['settled_at']*1000);
        return;
    }
    $exhaustions=array_map(static function (array $member): int {
        $last=(int)$member['settled_at'];
        $hunger=(int)$member['hunger'];
        // Hunger ticks stay anchored to join time while settled_at advances each minute for mood.
        return $hunger>0 ? $last+$hunger*PET_PARTY_HUNGER_SECONDS
            -($last-(int)$member['joined_at'])%PET_PARTY_HUNGER_SECONDS : $last;
    },$rows);
    $orderedExhaustions=$exhaustions;
    sort($orderedExhaustions,SORT_NUMERIC);
    $roomEnd=$orderedExhaustions[count($orderedExhaustions)-2];
    foreach ($rows as $index=>$m) {
        $last=(int)$m['settled_at'];
        $end=min($now,$roomEnd,$exhaustions[$index]);
        $minutes=max(0,intdiv($end-$last,PET_PARTY_MOOD_SECONDS));
        $hunger=(int)$m['hunger'];
        if ($minutes>0) {
            $settled=$last+$minutes*PET_PARTY_MOOD_SECONDS;
            $joined=(int)$m['joined_at'];
            $hunger-=intdiv($settled-$joined,PET_PARTY_HUNGER_SECONDS)-intdiv($last-$joined,PET_PARTY_HUNGER_SECONDS);
            pets_query($db,'UPDATE pet_care SET hunger=?,mood=? WHERE user_id=?',[$hunger,min(100,(int)$m['mood']+$minutes),$m['user_id']]);
            pets_query($db,'UPDATE pet_party_members SET settled_at=? WHERE user_id=?',[$settled,$m['user_id']]);
        }
        if ($hunger===0 || $roomEnd<=$now) pet_party_return($db,$m,$end*1000,$hunger===0);
    }
}

function pet_party_join(PDO $db, string $id, string $target, int $now): void {
    $seen=pets_query($db,'SELECT last_seen_at FROM pet_presence WHERE user_id=?',[$target])->fetchColumn();
    if ($seen===false || (int)$seen<$now-30) pets_error('对方的小猫还没上线。',409);
    pet_party_tick($db,$target,$now);
    $own=pet_party_member($db,$id);
    $other=pet_party_member($db,$target);
    if ($own && $other) {
        if ($own['party_id']===$other['party_id']) return;
        pets_error('两只猫咪正在不同的聚会，请先回家。',409);
    }
    foreach ([$id,$target] as $cat) {
        if (pets_visit_members($db,$cat,$now)) pets_error('请先结束当前串门再参加聚会。',409);
    }
    $room=$own['party_id']??$other['party_id']??auth_random_id();
    $members=pet_party_rows($db,$room);
    if (count($members)>=PET_PARTY_CAPACITY) pets_error('聚会已满 6 只猫咪。',409);
    foreach ([$id=>$own,$target=>$other] as $cat=>$member) {
        if ($member) continue;
        $cat=(string)$cat;
        if ((int)pet_care_ensure($db,$cat,$now)['hunger']<=0) pets_error('有小猫饿了，吃点东西再聚会吧。',409);
        pet_wand_cancel_practice($db,$cat,$now);
        pets_query($db,'DELETE FROM pet_input_activity WHERE user_id=?',[$cat]);
        pets_query($db,'INSERT INTO pet_party_members(user_id,party_id,joined_at,settled_at) VALUES(?,?,?,?)',[$cat,$room,$now,$now]);
    }
    foreach (pet_party_rows($db,$room) as $member)
        pet_event($db,$id,$member['user_id'],'party_start',$now);
}

function pet_party_leave(PDO $db, string $id, string $room, int $nowMs): void {
    $own=pet_party_member($db,$id);
    if (!$own || $own['party_id']!==$room) return;
    $now=intdiv($nowMs,1000);
    $starts=intdiv($now,3600)*3600;
    if ($now<$starts+PET_WAND_PARTY_SECONDS && pet_wand_available($db)) pet_wand_enroll_party($db,$room,$starts);
    pet_party_return($db,$own,$nowMs);
    $members=pet_party_rows($db,$room);
    if (count($members)===1) pet_party_return($db,$members[0],$nowMs);
}
