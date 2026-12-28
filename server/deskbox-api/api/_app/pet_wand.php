<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

const PET_WAND_BEAT_MS = 6000;
const PET_WAND_PARTY_SECONDS = 300;
const PET_WAND_PARTY_COUNTDOWN_SECONDS = 60;
const PET_WAND_PRACTICE_SECONDS = 60;
const PET_WAND_PRACTICE_MIN_ATTEMPTS = 8;
const PET_WAND_FREE_MAX_CATCHES = 1;
const PET_WAND_DAILY_POINTS = 3;
const PET_WAND_FINISH_GRACE = 20;
const PET_WAND_STATS = ['reach','timing','focus','tracking'];
const PET_WAND_HISTORY_PAGE = 8;
const PET_WAND_TRANSIT_MS = 450;

function pet_wand_available(PDO $db): bool {
    try {
        $db->query('SELECT r.seed,s.last_beat,t.points,a.hit FROM pet_wand_rounds r CROSS JOIN pet_wand_scores s CROSS JOIN pet_wand_training t CROSS JOIN pet_wand_attempts a WHERE 1=0');
        return true;
    } catch (PDOException $error) {
        if ($error->getCode()==='42S02' || str_contains($error->getMessage(),'no such table')) return false;
        throw $error;
    }
}

function pet_wand_training(PDO $db, string $id): array {
    return pets_query($db,'SELECT * FROM pet_wand_training WHERE user_id=?',[$id])->fetch(PDO::FETCH_ASSOC)
        ?: ['points'=>0,'reach'=>0,'timing'=>0,'focus'=>0,'tracking'=>0,'reward_day'=>'','rewarded_today'=>0];
}

function pet_wand_free_available(PDO $db): bool {
    try {
        $db->query('SELECT t.focus,t.tracking,s.focus,s.tracking FROM pet_wand_training t CROSS JOIN pet_wand_scores s WHERE 1=0');
        return true;
    } catch (PDOException $error) {
        if (in_array($error->getCode(),['42S02','42S22'],true) || str_contains($error->getMessage(),'no such column') || str_contains($error->getMessage(),'no such table')) return false;
        throw $error;
    }
}

function pet_wand_day(int $seconds): string { return gmdate('Y-m-d',$seconds+28800); }

function pet_wand_month(int $seconds): DateTimeImmutable {
    return (new DateTimeImmutable('@'.$seconds))->setTimezone(new DateTimeZone('Asia/Shanghai'))
        ->modify('first day of this month')->setTime(0,0);
}

function pet_wand_settle_practice(PDO $db, string $id, int $now): void {
    $rows=pets_query($db,"SELECT r.id,r.mode,r.ends_at,s.attempts,s.catches FROM pet_wand_rounds r JOIN pet_wand_scores s ON s.round_id=r.id
        WHERE s.user_id=? AND s.settled=0 AND ((r.mode='practice' AND r.ends_at<=?) OR (r.mode='free' AND r.ends_at<?))
        ORDER BY r.ends_at,r.id",[$id,$now,$now-PET_WAND_FINISH_GRACE])->fetchAll(PDO::FETCH_ASSOC);
    foreach ($rows as $row) {
        pets_query($db,'UPDATE pet_wand_scores SET settled=1 WHERE round_id=? AND user_id=?',[$row['id'],$id]);
        pet_wand_award_practice($db,$id,$row);
    }
}

function pet_wand_award_practice(PDO $db, string $id, array $round): void {
    $catches=(int)$round['catches'];
    if ((int)$round['attempts']<PET_WAND_PRACTICE_MIN_ATTEMPTS
        || ($round['mode']==='free' ? $catches>PET_WAND_FREE_MAX_CATCHES : $catches<3)) return;
    $training=pet_wand_training($db,$id);
    $day=pet_wand_day((int)$round['ends_at']);
    $daily=$training['reward_day']===$day?(int)$training['rewarded_today']:0;
    if ($daily>=PET_WAND_DAILY_POINTS) return;
    if (!isset($training['user_id'])) {
        pets_query($db,'INSERT INTO pet_wand_training(user_id,points,reward_day,rewarded_today) VALUES(?,1,?,1)',[$id,$day]);
    } else {
        pets_query($db,'UPDATE pet_wand_training SET points=points+1,reward_day=?,rewarded_today=? WHERE user_id=?',[$day,$daily+1,$id]);
    }
    pets_query($db,'UPDATE pet_wand_scores SET settled=2 WHERE round_id=? AND user_id=?',[$round['id'],$id]);
}

function pet_wand_round(PDO $db, string $mode, string $scope, int $starts, int $duration, ?string $id = null): array {
    $row=pets_query($db,'SELECT * FROM pet_wand_rounds WHERE mode=? AND scope_id=? AND starts_at=?',[$mode,$scope,$starts])->fetch(PDO::FETCH_ASSOC);
    if ($row) return $row;
    $round=['id'=>$id??auth_random_id(),'mode'=>$mode,'scope_id'=>$scope,'starts_at'=>$starts,'ends_at'=>$starts+$duration,'seed'=>auth_random_id()];
    pets_query($db,'INSERT INTO pet_wand_rounds(id,mode,scope_id,starts_at,ends_at,seed) VALUES(?,?,?,?,?,?)',array_values($round));
    return $round;
}

function pet_wand_player(PDO $db, array $round, string $id): array {
    $row=pets_query($db,'SELECT * FROM pet_wand_scores WHERE round_id=? AND user_id=?',[$round['id'],$id])->fetch(PDO::FETCH_ASSOC);
    if ($row) return $row;
    $training=pet_wand_training($db,$id);
    $stats=array_fill_keys(PET_WAND_STATS,0);
    if ($round['mode']==='party')
        foreach (PET_WAND_STATS as $stat) $stats[$stat]=(int)($training[$stat]??0);
    if (pet_wand_free_available($db))
        pets_query($db,'INSERT INTO pet_wand_scores(round_id,user_id,reach,timing,focus,tracking) VALUES(?,?,?,?,?,?)',[$round['id'],$id,...array_values($stats)]);
    else
        pets_query($db,'INSERT INTO pet_wand_scores(round_id,user_id,reach,timing) VALUES(?,?,?,?)',[$round['id'],$id,$stats['reach'],$stats['timing']]);
    return $stats+['attempts'=>0,'catches'=>0,'last_beat'=>-1,'last_hit'=>0,'settled'=>0];
}

function pet_wand_bonuses(array $player): array {
    $bonus=static function (string $stat,int $scale,int $half) use ($player): int {
        $points=(int)($player[$stat]??0);
        return (int)floor($scale*$points/($points+$half));
    };
    return ['range'=>$bonus('reach',35,6),'early_ms'=>$bonus('timing',200,4),
        'late_ms'=>$bonus('focus',180,5),'trailing_range'=>$bonus('tracking',24,5)];
}

function pet_wand_beat(array $round, int $beat): array {
    $random=array_values(unpack('C*',hash_hmac('sha256',(string)$beat,$round['seed'],true)));
    $start=150+$random[0]*700/255;
    $target=140+$random[1]*720/255;
    $dodge=$target<500?800+$random[2]/3:200-$random[2]/3;
    return ['number'=>$beat,'at_ms'=>(int)$round['starts_at']*1000+$beat*PET_WAND_BEAT_MS,
        'from'=>(int)$start,'dodge'=>(int)$dodge,'target'=>(int)$target,'open_ms'=>2450+$random[3]*3,
        'close_ms'=>4800,'drift'=>$target<500?36:-36,'pattern'=>$random[4]%3];
}

function pet_wand_target(array $cue, int $elapsed): float {
    if ($elapsed>$cue['close_ms'])
        return $cue['target']+$cue['drift']+($cue['dodge']-$cue['target']-$cue['drift'])*min(1,($elapsed-$cue['close_ms'])/650);
    $progress=max(0,min(1,($elapsed-$cue['open_ms'])/($cue['close_ms']-$cue['open_ms'])));
    return $cue['target']+$cue['drift']*$progress;
}

function pet_wand_rankings(PDO $db, string $round): array {
    $rows=pets_query($db,'SELECT s.user_id,p.name,s.catches,s.attempts,s.last_beat,s.last_hit FROM pet_wand_scores s
        JOIN pet_profiles p ON p.user_id=s.user_id WHERE s.round_id=? ORDER BY s.catches DESC,s.user_id',[$round])->fetchAll(PDO::FETCH_ASSOC);
    $previous=null;
    foreach ($rows as $index=>&$row) {
        foreach (['catches','attempts','last_beat','last_hit'] as $key) $row[$key]=(int)$row[$key];
        if ($row['catches']!==$previous) { $rank=$index+1; $previous=$row['catches']; }
        $row['rank']=$rank;
    }
    unset($row);
    return $rows;
}

function pet_wand_view(PDO $db, array $round, string $id, int $nowMs, int $joined = 0): array {
    $player=pet_wand_player($db,$round,$id);
    $starts=(int)$round['starts_at']; $ends=(int)$round['ends_at'];
    $beat=max(0,intdiv($nowMs-$starts*1000,PET_WAND_BEAT_MS));
    $beats=[];
    for ($index=$beat;$index<=$beat+1 && $starts*1000+$index*PET_WAND_BEAT_MS<$ends*1000;$index++)
        $beats[]=pet_wand_beat($round,$index);
    return ['id'=>$round['id'],'mode'=>$round['mode'],'starts_at'=>$starts,'ends_at'=>$ends,'beats'=>$beats,
        'first_beat'=>max(0,(int)ceil(($joined-$starts)*1000/PET_WAND_BEAT_MS)),
        'last_beat'=>(int)$player['last_beat'],'reach'=>(int)$player['reach'],'timing'=>(int)$player['timing'],
        'bonuses'=>pet_wand_bonuses($player),
        'rankings'=>pet_wand_rankings($db,$round['id'])];
}

function pet_wand_history(PDO $db, string $id, string $before, int $now): array {
    [$time,$roundId]=$before==='' ? [$now+1,''] : explode(':',$before,2);
    $rows=pets_query($db,"SELECT r.id,r.starts_at,r.ends_at FROM pet_wand_rounds r JOIN pet_wand_scores s ON s.round_id=r.id
        WHERE s.user_id=? AND r.mode='party' AND r.ends_at<=? AND (r.starts_at<? OR (r.starts_at=? AND r.id<?))
        ORDER BY r.starts_at DESC,r.id DESC LIMIT ".(PET_WAND_HISTORY_PAGE+1),[$id,$now,(int)$time,(int)$time,$roundId])->fetchAll(PDO::FETCH_ASSOC);
    $page=array_slice($rows,0,PET_WAND_HISTORY_PAGE);
    $last=end($page);
    $next=count($rows)>PET_WAND_HISTORY_PAGE?$last['starts_at'].':'.$last['id']:null;
    $firstPlaces=pet_wand_history_first_places($db,$page,$now);
    foreach ($page as &$round) {
        $round['starts_at']=(int)$round['starts_at'];
        $round['ends_at']=(int)$round['ends_at'];
        $round['rankings']=pet_wand_rankings($db,$round['id']);
        foreach ($round['rankings'] as &$score) {
            $totals=$firstPlaces[$round['id']][$score['user_id']]??null;
            $score['first_place_number']=(int)($totals['total']??0);
            $score['monthly_first_places']=(int)($totals['monthly']??0);
        }
        unset($score);
    }
    unset($round);
    return ['rounds'=>$page,'next_before'=>$next];
}

function pet_wand_history_first_places(PDO $db, array $rounds, int $now): array {
    if (!$rounds) return [];
    $roundIds=array_column($rounds,'id');
    $slots=implode(',',array_fill(0,count($roundIds),'?'));
    $monthCases=str_repeat(' WHEN ? THEN CAST(? AS SIGNED)',count($rounds));
    $monthArgs=[];
    foreach ($rounds as $round) {
        $monthArgs[]=$round['id'];
        $monthArgs[]=pet_wand_month((int)$round['starts_at'])->getTimestamp();
    }
    $rows=pets_query($db,"SELECT shown.id, current_score.user_id, COUNT(*) AS total,
        SUM(CASE WHEN earlier.starts_at >= (CASE shown.id $monthCases END) THEN 1 ELSE 0 END) AS monthly
        FROM pet_wand_rounds shown
        JOIN pet_wand_scores current_score ON current_score.round_id=shown.id
        JOIN pet_wand_scores earlier_score ON earlier_score.user_id=current_score.user_id
        JOIN pet_wand_rounds earlier ON earlier.id=earlier_score.round_id
        WHERE shown.id IN ($slots) AND earlier.mode='party' AND earlier.ends_at<=?
          AND (earlier.starts_at<shown.starts_at OR (earlier.starts_at=shown.starts_at AND earlier.id<=shown.id))
          AND NOT EXISTS (SELECT 1 FROM pet_wand_scores rival
                          WHERE rival.round_id=earlier.id AND rival.catches>earlier_score.catches)
        GROUP BY shown.id,current_score.user_id",[...$monthArgs,...$roundIds,$now]);
    $firstPlaces=[];
    foreach ($rows as $row) $firstPlaces[$row['id']][$row['user_id']]=$row;
    return $firstPlaces;
}

function pet_wand_podium(PDO $db, int $now): array {
    $month=pet_wand_month($now);
    $rows=pets_query($db,"SELECT s.user_id, COUNT(*) AS wins
        FROM pet_wand_rounds r JOIN pet_wand_scores s ON s.round_id=r.id
        WHERE r.mode='party' AND r.starts_at>=? AND r.starts_at<? AND r.ends_at<=?
          AND NOT EXISTS (SELECT 1 FROM pet_wand_scores rival
                          WHERE rival.round_id=r.id AND rival.catches>s.catches)
        GROUP BY s.user_id ORDER BY wins DESC,MIN(r.starts_at),s.user_id LIMIT 3",
        [$month->getTimestamp(),$month->modify('+1 month')->getTimestamp(),$now])->fetchAll(PDO::FETCH_ASSOC);
    $leaders=[];
    foreach ($rows as $index=>$row) {
        $profile=pets_query($db,'SELECT user_id,name,outfit_json,revision FROM pet_profiles WHERE user_id=?',[$row['user_id']])->fetch(PDO::FETCH_ASSOC);
        if ($profile) $leaders[]=pets_public($profile,true)+['rank'=>$index+1,'wins'=>(int)$row['wins']];
    }
    return ['month'=>$month->format('Y-m'),'leaders'=>$leaders];
}

function pet_wand_practice(PDO $db, string $id): ?array {
    return pets_query($db,"SELECT r.*,s.attempts,s.catches,s.settled FROM pet_wand_rounds r JOIN pet_wand_scores s ON s.round_id=r.id AND s.user_id=r.scope_id
        WHERE r.mode IN ('practice','free') AND r.scope_id=? ORDER BY r.starts_at DESC LIMIT 1",[$id])->fetch(PDO::FETCH_ASSOC) ?: null;
}

function pet_wand_finish_party(PDO $db, string $party, int $now): void {
    if (!pet_wand_available($db) || count(pet_party_rows($db,$party))>=2) return;
    pets_query($db,"UPDATE pet_wand_rounds SET ends_at=? WHERE mode='party' AND scope_id=? AND starts_at<=? AND ends_at>?",[$now,$party,$now,$now]);
    pets_query($db,"DELETE FROM pet_wand_rounds WHERE mode='party' AND scope_id=? AND starts_at>?",[$party,$now]);
}

function pet_wand_enroll_party(PDO $db, string $party, int $starts): array {
    $round=pet_wand_round($db,'party',$party,$starts,PET_WAND_PARTY_SECONDS);
    $members=pets_query($db,'SELECT m.user_id FROM pet_party_members m LEFT JOIN pet_wand_scores s
        ON s.user_id=m.user_id AND s.round_id=? WHERE m.party_id=? AND s.user_id IS NULL',[$round['id'],$party]);
    foreach ($members->fetchAll(PDO::FETCH_COLUMN) as $member) pet_wand_player($db,$round,(string)$member);
    return $round;
}

function pet_wand_cancel_practice(PDO $db, string $id, int $now, ?string $expectedRound = null): void {
    if (!pet_wand_available($db)) return;
    $round=pet_wand_practice($db,$id);
    if (!$round || (int)$round['settled']!==0 || ($round['mode']==='practice' && (int)$round['ends_at']<=$now)
        || ($expectedRound!==null && $round['id']!==$expectedRound)) return;
    pets_query($db,'UPDATE pet_wand_scores SET settled=3 WHERE round_id=? AND user_id=?',[$round['id'],$id]);
    pets_query($db,'UPDATE pet_wand_rounds SET ends_at=? WHERE id=?',[min($now,(int)$round['ends_at']),$round['id']]);
}

function pet_wand_snapshot(PDO $db, string $id, ?array $party, int $nowMs): array {
    $now=intdiv($nowMs,1000);
    pet_wand_settle_practice($db,$id,$now);
    $training=pet_wand_training($db,$id);
    $practice=pet_wand_practice($db,$id);
    $round=null;
    $next=intdiv($now,3600)*3600;
    if ($now>=$next+PET_WAND_PARTY_SECONDS) $next+=3600;
    if ($party && $now>=$next-PET_WAND_PARTY_COUNTDOWN_SECONDS) {
        if ($now>=$next) {
            $partyRound=pet_wand_enroll_party($db,$party['party_id'],$next);
            $round=pet_wand_view($db,$partyRound,$id,$nowMs,(int)$party['joined_at']);
        } else {
            $partyRound=pet_wand_round($db,'party',$party['party_id'],$next,PET_WAND_PARTY_SECONDS);
            $round=['id'=>$partyRound['id'],'mode'=>'party','starts_at'=>$next,'ends_at'=>$next+PET_WAND_PARTY_SECONDS,
                'beats'=>[pet_wand_beat($partyRound,0)]];
        }
    } elseif (!$party && $practice && (int)$practice['settled']===0 && !pets_visit_members($db,$id,$now)) {
        if ($practice['mode']==='free') {
            $round=['id'=>$practice['id'],'mode'=>'free','starts_at'=>(int)$practice['starts_at'],'ends_at'=>(int)$practice['ends_at']];
        } elseif ($now<(int)$practice['ends_at']) {
            $round=pet_wand_view($db,$practice,$id,$nowMs);
        }
    }
    $lastPractice=null;
    if ($practice && (int)$practice['settled']!==0) {
        $lastPractice=['id'=>$practice['id'],'attempts'=>(int)$practice['attempts'],'catches'=>(int)$practice['catches'],
            'point'=>(int)$practice['settled']===2,'cancelled'=>(int)$practice['settled']===3];
    }
    return ['server_ms'=>$nowMs,'owned'=>pet_quantity($db,$id,'teaser_wand')>0,'next_party_at'=>$next,'round'=>$round,'free_practice'=>pet_wand_free_available($db),
        'free_practice_goal'=>['min_attempts'=>PET_WAND_PRACTICE_MIN_ATTEMPTS,'max_catches'=>PET_WAND_FREE_MAX_CATCHES],
        'training'=>['points'=>(int)$training['points'],'reach'=>(int)$training['reach'],'timing'=>(int)$training['timing'],
            'focus'=>(int)($training['focus']??0),'tracking'=>(int)($training['tracking']??0),
            'daily_points'=>$training['reward_day']===pet_wand_day($now)?(int)$training['rewarded_today']:0,'daily_limit'=>PET_WAND_DAILY_POINTS],
        'last_practice'=>$lastPractice,'history'=>pet_wand_history($db,$id,'',$now)];
}

function pet_wand_action(PDO $db, string $id, string $action, array $body, int $nowMs): bool {
    if (!in_array($action,['wand_practice','wand_cancel','wand_allocate','wand_free_start','wand_free_finish'],true)) return false;
    if (!pet_wand_available($db)) pets_error('逗猫棒赛事尚未开放。',409);
    $now=intdiv($nowMs,1000);
    if ($action==='wand_cancel') {
        $round=$body['round']??null;
        if (!is_string($round) || !preg_match('/\A[a-f0-9]{32}\z/',$round)) pets_error('练习场次无效。');
        pet_wand_cancel_practice($db,$id,$now,$round);
        return true;
    }
    if ($action==='wand_free_finish') {
        $round=pet_wand_practice($db,$id);
        if (!$round || $round['mode']!=='free' || $round['id']!==($body['round']??null)) pets_error('练习场次已更新。',409);
        if ((int)$round['settled']!==0) return true;
        if ($now<(int)$round['ends_at'] || $now>(int)$round['ends_at']+PET_WAND_FINISH_GRACE
            || pet_party_member($db,$id) || pets_visit_members($db,$id,$now)) pets_error('这次自由逗猫已结束或未练满。',409);
        $attempts=$body['attempts']??null; $catches=$body['catches']??null;
        if (!is_int($attempts) || !is_int($catches) || $attempts<0 || $attempts>120 || $catches<0 || $catches>$attempts)
            pets_error('自由逗猫成绩无效。');
        pets_query($db,'UPDATE pet_wand_scores SET attempts=?,catches=?,settled=1 WHERE round_id=? AND user_id=?',[$attempts,$catches,$round['id'],$id]);
        pet_wand_award_practice($db,$id,array_replace($round,['attempts'=>$attempts,'catches'=>$catches]));
        return true;
    }
    if ($action==='wand_practice' || $action==='wand_free_start') {
        $free=$action==='wand_free_start';
        if ($free && !pet_wand_free_available($db)) pets_error('自由逗猫训练尚未开放。',409);
        $roundId=$free?($body['round']??null):null;
        if ($free && (!is_string($roundId) || !preg_match('/\A[a-f0-9]{32}\z/',$roundId))) pets_error('练习场次无效。');
        if (pet_quantity($db,$id,'teaser_wand')<1) pets_error('请先到金币商店购买逗猫棒。',409);
        if (pet_party_member($db,$id) || pets_visit_members($db,$id,$now)) pets_error('猫咪回家后才能练习。',409);
        pet_wand_settle_practice($db,$id,$now);
        $latest=pet_wand_practice($db,$id);
        if ($latest && (int)$latest['settled']===0) {
            if (!$free || $latest['id']===$roundId) return true;
            pet_wand_cancel_practice($db,$id,$now);
        }
        if ($free && pets_query($db,'SELECT 1 FROM pet_wand_rounds WHERE id=?',[$roundId])->fetchColumn())
            pets_error('练习场次已使用。',409);
        pets_query($db,"DELETE FROM pet_wand_rounds WHERE mode IN ('practice','free') AND scope_id=?",[$id]);
        $round=pet_wand_round($db,$free?'free':'practice',$id,$now+3,PET_WAND_PRACTICE_SECONDS,$roundId);
        pet_wand_player($db,$round,$id);
        return true;
    }
    $stat=$body['stat']??null;
    if (!in_array($stat,PET_WAND_STATS,true)) pets_error('训练属性无效。');
    if (!in_array($stat,['reach','timing'],true) && !pet_wand_free_available($db)) pets_error('新训练属性尚未开放。',409);
    pet_wand_settle_practice($db,$id,$now);
    $starts=intdiv($now,3600)*3600;
    $party=pet_party_member($db,$id);
    if ($party && $now<$starts+PET_WAND_PARTY_SECONDS) pet_wand_enroll_party($db,$party['party_id'],$starts);
    $training=pet_wand_training($db,$id);
    if ((int)$training['points']<1) pets_error('训练点数不足。',409);
    pets_query($db,"UPDATE pet_wand_training SET points=points-1,$stat=$stat+1 WHERE user_id=?",[$id]);
    return true;
}

function pet_wand_pounce(PDO $db, string $id, array $body, int $nowMs): array {
    $now=intdiv($nowMs,1000);
    $roundId=$body['round']??null; $beat=$body['beat']??null; $aim=$body['aim']??null; $at=$body['at_ms']??null;
    if (!is_string($roundId) || !preg_match('/\A[a-f0-9]{32}\z/',$roundId) || !is_int($beat) || $beat<0 || $beat>=50 || !is_int($aim) || $aim<0 || $aim>1000)
        pets_error('扑抓参数无效。');
    $previous=pets_query($db,'SELECT hit FROM pet_wand_attempts WHERE round_id=? AND user_id=? AND beat=?',[$roundId,$id,$beat])->fetchColumn();
    if ($previous!==false) return ['round'=>$roundId,'beat'=>$beat,'hit'=>(bool)$previous];
    $round=pets_query($db,'SELECT * FROM pet_wand_rounds WHERE id=?',[$roundId])->fetch(PDO::FETCH_ASSOC);
    if (!$round || $now<(int)$round['starts_at'] || $now>=(int)$round['ends_at']) pets_error('这一局已经结束或尚未开始。',409);
    $party=pet_party_member($db,$id);
    if ($round['mode']==='party') {
        if (!$party || $party['party_id']!==$round['scope_id'] || count(pet_party_rows($db,$party['party_id']))<2) pets_error('只有本场聚会的猫咪可以扑抓。',409);
        pet_wand_enroll_party($db,$party['party_id'],(int)$round['starts_at']);
    } elseif ($round['mode']!=='practice' || $round['scope_id']!==$id || $party || pets_visit_members($db,$id,$now) || pet_quantity($db,$id,'teaser_wand')<1) {
        pets_error('猫咪回家且拥有逗猫棒后才能练习。',409);
    }
    $cue=pet_wand_beat($round,$beat);
    if ($party && (int)$party['joined_at']*1000>$cue['at_ms']) pets_error('请从下一次机会开始扑抓。',409);
    $elapsed=(is_int($at)?max($nowMs-PET_WAND_TRANSIT_MS,min($nowMs,$at)):$nowMs)-$cue['at_ms'];
    if ($nowMs<$cue['at_ms'] || $elapsed<0 || $elapsed>=PET_WAND_BEAT_MS) pets_error('这一次扑抓已错过。',409);
    $player=pet_wand_player($db,$round,$id);
    if ($beat<=(int)$player['last_beat']) pets_error('这一次扑抓已错过。',409);
    $bonus=pet_wand_bonuses($player);
    $offset=$aim-pet_wand_target($cue,$elapsed);
    $direction=$elapsed>$cue['close_ms']?$cue['dodge']-$cue['target']-$cue['drift']:$cue['drift'];
    $trailing=$elapsed>=$cue['open_ms'] && $offset*$direction<0?$bonus['trailing_range']:0;
    $hit=abs($offset)<=110+$bonus['range']+$trailing
        && $elapsed>=$cue['open_ms']-$bonus['early_ms'] && $elapsed<=$cue['close_ms']+$bonus['late_ms'];
    pets_query($db,'INSERT INTO pet_wand_attempts(round_id,user_id,beat,hit) VALUES(?,?,?,?)',[$roundId,$id,$beat,(int)$hit]);
    pets_query($db,'UPDATE pet_wand_scores SET attempts=attempts+1,catches=catches+?,last_beat=?,last_hit=? WHERE round_id=? AND user_id=?',
        [(int)$hit,$beat,(int)$hit,$roundId,$id]);
    return ['round'=>$roundId,'beat'=>$beat,'hit'=>$hit];
}

function pet_wand_request(PDO $db, string $id, array $body, int $nowMs): array {
    if (!pet_wand_available($db)) pets_error('逗猫棒赛事尚未开放。',409);
    $now=intdiv($nowMs,1000);
    $action=$body['action']??null;
    if ($action==='podium') return pet_wand_podium($db,$now);
    if ($action==='history') {
        $before=$body['before']??'';
        if (!is_string($before) || ($before!=='' && !preg_match('/\A[0-9]{1,12}:[a-f0-9]{32}\z/',$before)))
            pets_error('赛事记录位置无效。');
        return pet_wand_history($db,$id,$before,$now);
    }
    if ($action!=='pounce') pets_error('不支持这个操作。');
    $db->beginTransaction();
    try {
        pets_query($db,'SELECT id FROM pet_social_lock WHERE id=1'.($db->getAttribute(PDO::ATTR_DRIVER_NAME)==='sqlite'?'':' FOR UPDATE'))->fetchColumn();
        pet_party_tick($db,$id,$now);
        $result=pet_wand_pounce($db,$id,$body,$nowMs);
        $db->commit();
        return $result;
    } catch (Throwable $error) {
        if ($db->inTransaction()) $db->rollBack();
        throw $error;
    }
}
