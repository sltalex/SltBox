<?php
declare(strict_types=1);

check(!in_array('teaser_wand',array_column(callPet('a','state')['shop'],'id'),true),'Hide the wand until the database migration is ready');
denied(fn()=>callPet('a','buy',['item'=>'teaser_wand']),409);
$db->exec('CREATE TABLE pet_wand_rounds(id TEXT PRIMARY KEY,mode TEXT,scope_id TEXT,starts_at INT,ends_at INT,seed TEXT,UNIQUE(mode,scope_id,starts_at));
CREATE TABLE pet_wand_scores(round_id TEXT,user_id TEXT,attempts INT DEFAULT 0,catches INT DEFAULT 0,last_beat INT DEFAULT -1,last_hit INT DEFAULT 0,reach INT DEFAULT 0,timing INT DEFAULT 0,settled INT DEFAULT 0,PRIMARY KEY(round_id,user_id),FOREIGN KEY(round_id) REFERENCES pet_wand_rounds(id) ON DELETE CASCADE);
CREATE TABLE pet_wand_training(user_id TEXT PRIMARY KEY,points INT DEFAULT 0,reach INT DEFAULT 0,timing INT DEFAULT 0,reward_day TEXT DEFAULT "",rewarded_today INT DEFAULT 0);
CREATE TABLE pet_wand_attempts(round_id TEXT,user_id TEXT,beat INT,hit INT,PRIMARY KEY(round_id,user_id,beat),FOREIGN KEY(round_id,user_id) REFERENCES pet_wand_scores(round_id,user_id) ON DELETE CASCADE);
PRAGMA foreign_keys=ON;');
check(!pet_wand_free_available($db),'Original schema remains compatible until the new migration is applied');
foreach (['pet_wand_training','pet_wand_scores'] as $table) {
    $db->exec("ALTER TABLE $table ADD focus INT NOT NULL DEFAULT 0");
    $db->exec("ALTER TABLE $table ADD tracking INT NOT NULL DEFAULT 0");
}

function wandTry(string $user, array $round, int $beat, int $offset = 0, int $aimOffset = 0, int $delay = 80): array {
    global $db;
    $stored=pets_query($db,'SELECT * FROM pet_wand_rounds WHERE id=?',[$round['id']])->fetch(PDO::FETCH_ASSOC);
    $cue=pet_wand_beat($stored,$beat);
    $elapsed=$cue['open_ms']+$offset;
    $at=$cue['at_ms']+$elapsed;
    $aim=(int)round(pet_wand_target($cue,$elapsed))+$aimOffset;
    return pet_wand_request($db,$user,['action'=>'pounce','round'=>$round['id'],'beat'=>$beat,'at_ms'=>$at,'aim'=>$aim],$at+$delay);
}

function wandPractice(string $user, int $time, int $attempts, int $hits): array {
    $practice=callPet($user,'wand_practice',[],$time)['wand']['round'];
    for ($beat=0;$beat<$attempts;$beat++) {
        $result=wandTry($user,$practice,$beat,$beat<$hits?0:-400);
        check($result['hit']===($beat<$hits),'Each practice attempt receives the expected authoritative verdict');
    }
    return $practice;
}

$hour=(int)(new DateTimeImmutable('2030-01-03 15:00:00+08:00'))->getTimestamp();
foreach (['wand_a','wand_b','wand_c','wand_d','wand_e'] as $user) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$user,$user]);
    callPet($user,'state',[],$hour-65);
}
pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,1,2000)',['wand_a']);
denied(fn()=>callPet('wand_b','wand_practice',[],$hour-64),409);
$bought=callPet('wand_a','buy',['item'=>'teaser_wand'],$hour-64);
check($bought['wand']['owned'] && $bought['account_wallet']['coins']===500 && $bought['me']['coins']===20,'Permanent wand costs 1500 account coins');
denied(fn()=>callPet('wand_a','buy',['item'=>'teaser_wand'],$hour-63),409);
$room=callPet('wand_a','party_join',['target'=>'wand_b'],$hour-62)['party']['id'];
check(callPet('wand_a','state',[],$hour-61)['wand']['round']===null,'Countdown stays hidden until HH:59:00 Beijing time');
$countdown=callPet('wand_a','state',[],$hour-60)['wand']['round'];
check($countdown['starts_at']===$hour && $countdown['ends_at']===$hour+300 && !isset($countdown['rankings']),'One-minute countdown precedes five minutes of play');
denied(fn()=>callPet('wand_a','wand_practice',[],$hour-10),409);
pets_query($db,'INSERT INTO pet_wand_training(user_id,points) VALUES(?,2)',['wand_a']);
$round=callPet('wand_a','wand_allocate',['stat'=>'reach'],$hour)['wand']['round'];
check($round['id']===$countdown['id'] && $round['reach']===0 && count($round['rankings'])===2,'Round preserves the roster and freezes stats before the first operation at the hour');
check(wandTry('wand_a',$round,0)['hit'] && wandTry('wand_b',$round,0)['hit'],'An owner and a cat without a wand both score on the same opportunity');
check(wandTry('wand_b',$round,0,-800)['hit'],'A duplicate attempt returns its original receipt');
$board=callPet('wand_a','state',[],$hour+3)['wand']['round']['rankings'];
check(array_column($board,'rank')===[1,1] && array_column($board,'catches')===[1,1] && array_column($board,'attempts')===[1,1],'Ties share rank and retries add nothing');
$other=callPet('wand_c','party_join',['target'=>'wand_a'],$hour+4)['wand']['round'];
check($other['first_beat']===1 && $other['id']===$round['id'],'A late joiner enters at the next opportunity');
denied(fn()=>wandTry('wand_c',$round,0,750),409);
check(wandTry('wand_c',$round,1)['hit'],'The next opportunity is open to the new member');
check(!wandTry('wand_b',$round,1,-1)['hit'] && !wandTry('wand_b',$round,2,0,111)['hit'],'An early click and a click outside the base range miss');
check(wandTry('wand_b',$round,3,0,110)['hit'],'An untrained cat can catch at the edge of its base range');
callPet('wand_e','state',[],$hour+23);
$elsewhere=callPet('wand_d','party_join',['target'=>'wand_e'],$hour+23)['wand']['round'];
check($elsewhere['id']!==$round['id'] && count($elsewhere['rankings'])===2,'Simultaneous parties have isolated rounds');
denied(fn()=>wandTry('wand_d',$round,4),409);
callPet('wand_a','party_leave',['party'=>$room],$hour+26);
denied(fn()=>wandTry('wand_a',$round,4),409);
$history=pet_wand_request($db,'wand_a',['action'=>'history'],$hour*1000+300000);
check(count($history['rounds'])===1 && array_column($history['rounds'][0]['rankings'],'catches')===[2,1,1],'A departed cat keeps its score and can see the settled round');
check(array_column($history['rounds'][0]['rankings'],'first_place_number')===[1,0,0],
    'Cats who have never won display zero first places');
denied(fn()=>wandTry('wand_b',$round,49,2000,0,2000),409);
check(callPet('wand_b','state',[],$hour+300)['wand']['round']===null,'Party finishes at five minutes');

$after=$hour+400;
$cancelled=wandPractice('wand_a',$after,8,3);
callPet('wand_a','wand_cancel',['round'=>$cancelled['id']],$after+54);
$result=callPet('wand_a','state',[],$after+63)['wand'];
check($result['last_practice']['cancelled'] && !$result['last_practice']['point'],'Manual cancellation forfeits a practice reward');
$short=wandPractice('wand_a',$after+70,7,3);
check(!callPet('wand_a','state',[],$short['ends_at'])['wand']['last_practice']['point'],'Seven attempts are insufficient');
$misses=wandPractice('wand_a',$after+140,8,2);
check(!callPet('wand_a','state',[],$misses['ends_at'])['wand']['last_practice']['point'],'Two catches are insufficient');
$interrupted=wandPractice('wand_a',$after+210,8,3);
callPet('wand_b','state',[],$after+263);
callPet('wand_a','party_join',['target'=>'wand_b'],$after+263);
$joined=callPet('wand_a','party_leave',['party'=>$room],$after+264)['wand']['last_practice'];
check($joined['id']===$interrupted['id'] && $joined['cancelled'] && !$joined['point'],'Joining a party cancels practice and prevents award');

foreach ([280,350,420] as $index=>$start) {
    $practice=wandPractice('wand_a',$after+$start,8,3);
    check($practice['reach']===0 && $practice['timing']===0,'Practice always uses baseline catch parameters');
    $progress=callPet('wand_a','state',[],$practice['ends_at'])['wand'];
    check($progress['last_practice']['point'] && $progress['training']['daily_points']===$index+1,'The first three qualifying practices award points');
    check(count($progress['history']['rounds'])===1,'Practice stays out of party history');
}
$training=callPet('wand_a','wand_allocate',['stat'=>'timing'],$after+490)['wand']['training'];
check($training['timing']===1 && $training['points']===3,'Allocation spends one earned point');
$next=$hour+3600;
callPet('wand_b','state',[],$next-1);
foreach (['wand_a','wand_b','wand_c'] as $user)
    pets_query($db,'UPDATE pet_care SET hunger=100,updated_at=? WHERE user_id=?',[$next-1,$user]);
callPet('wand_a','party_join',['target'=>'wand_b'],$next-1);
$boost=callPet('wand_a','state',[],$next)['wand']['round'];
check(wandTry('wand_a',$boost,0,-40,115)['hit'] && !wandTry('wand_b',$boost,0,-40,115)['hit'],'Allocated range and timing apply in the next party round');
check(!wandTry('wand_a',$boost,1,-41)['hit'],'Timing does not extend beyond the allocated benefit');
check(!wandTry('wand_a',$boost,2,0,0,3000)['hit'],'An excessively delayed timestamp cannot restore an old catch window');
$newRoom=callPet('wand_a','state',[],$next+16)['party']['id'];
callPet('wand_a','party_leave',['party'=>$newRoom],$next+17);
callPet('wand_b','party_leave',['party'=>$newRoom],$next+17);
check(pet_wand_request($db,'wand_a',['action'=>'history'],($next+17)*1000)['rounds'][0]['ends_at']===$next+17,'Disbanding ends the active round immediately');

$tomorrow=$hour+86400;
foreach ([0,70] as $start) {
    $practice=wandPractice('wand_a',$tomorrow+$start,8,3);
    check(callPet('wand_a','state',[],$practice['ends_at'])['wand']['last_practice']['point'],'Daily allowance resets the next Beijing day');
}
$extra=wandPractice('wand_a',$tomorrow+86400,8,3);
$progress=callPet('wand_a','state',[],$extra['ends_at'])['wand'];
check($progress['last_practice']['point'] && array_sum(array_intersect_key($progress['training'],array_flip([...PET_WAND_STATS,'points'])))===8,'Practice continues awarding points after the old lifetime limit');
foreach (range(1,8) as $index) {
    $old=pet_wand_round($db,'party',auth_random_id(),$hour-3600,300);
    pet_wand_player($db,$old,'wand_a');
}
$crossRoomWin=pet_wand_round($db,'party',auth_random_id(),$hour-7200,300);
foreach (['wand_b','wand_c'] as $winner) pet_wand_player($db,$crossRoomWin,$winner);
pets_query($db,'UPDATE pet_wand_scores SET catches=1 WHERE round_id=?',[$crossRoomWin['id']]);
$first=pet_wand_request($db,'wand_a',['action'=>'history'],$extra['ends_at']*1000);
$second=pet_wand_request($db,'wand_a',['action'=>'history','before'=>$first['next_before']],$extra['ends_at']*1000);
check(count(array_unique(array_merge(array_column($first['rounds'],'id'),array_column($second['rounds'],'id'))))===10 && $second['next_before']===null,'History pagination preserves every round even when start times are identical');
$lastScores=array_column($first['rounds'][0]['rankings'],null,'user_id');
$previousScores=array_column($first['rounds'][1]['rankings'],null,'user_id');
check($lastScores['wand_a']['first_place_number']===9 && $lastScores['wand_b']['rank']===2 &&
    $lastScores['wand_b']['first_place_number']===2 && $previousScores['wand_a']['first_place_number']===8 &&
    $previousScores['wand_b']['first_place_number']===2,'Each cat’s total includes earlier wins across rooms even when they lose this round');
check(array_column(array_map(static fn(array $item): array => $item['rankings'][0],$second['rounds']),'first_place_number')===[2,1],
    'Older pages keep the original win ordinals for rounds with identical start times');
$tiedHistory=pet_wand_request($db,'wand_c',['action'=>'history'],$extra['ends_at']*1000)['rounds'];
foreach ($tiedHistory as $past) {
    if ($past['id']===$crossRoomWin['id']) {
        check(array_column($past['rankings'],'monthly_first_places')===[1,1],'Tied first places each count once');
    }
}
check(pet_wand_request($db,'wand_d',['action'=>'history'],$extra['ends_at']*1000)['rounds'][0]['id']===$elsewhere['id'],'History is scoped to the authenticated participant');

$newDay=$tomorrow+2*86400;
foreach ([[7,0,0],[8,2,0],[8,0,1],[8,1,2],[9,1,3],[8,0,3]] as $i=>[$attempts,$catches,$earned]) {
    $time=$newDay+$i*90;
    $id=auth_random_id();
    $start=callPet('wand_a','wand_free_start',['round'=>$id],$time)['wand'];
    check($start['free_practice'] && $start['free_practice_goal']===['min_attempts'=>8,'max_catches'=>1] && $start['round']['mode']==='free' && $start['round']['id']===$id &&
        !isset($start['round']['beats']),'Free play starts a timed scoring session without a second game');
    $finish=['round'=>$id,'attempts'=>$attempts,'catches'=>$catches];
    $end=$start['round']['ends_at'];
    denied(fn()=>callPet('wand_a','wand_free_finish',$finish,$end-1),409);
    denied(fn()=>callPet('wand_b','wand_free_finish',$finish,$end),409);
    denied(fn()=>callPet('wand_a','wand_free_finish',array_replace($finish,['catches'=>$attempts+1]),$end),400);
    $done=callPet('wand_a','wand_free_finish',$finish,$end)['wand'];
    $duplicate=callPet('wand_a','wand_free_finish',$finish,$end+1)['wand'];
    check($done['last_practice']['id']===$id && $done['training']['daily_points']===$earned &&
        $done['last_practice']['point']===in_array($i,[2,3,4],true) && $done['training']===$duplicate['training'],
        'Free training requires eight attempts and fewer than two catches, with at most three points per day');
}
$id=auth_random_id();
$interrupt=callPet('wand_a','wand_free_start',['round'=>$id],$newDay+540)['wand']['round'];
callPet('wand_a','wand_cancel',['round'=>$id],$newDay+541);
$cancelled=callPet('wand_a','wand_free_finish',['round'=>$id,'attempts'=>8,'catches'=>1],$interrupt['ends_at'])['wand']['last_practice'];
check($cancelled['cancelled'] && !$cancelled['point'],'A cancelled free session cannot be settled for points');

pets_query($db,'UPDATE pet_wand_training SET points=4,reach=3,focus=3,tracking=3 WHERE user_id=?',['wand_a']);
foreach (['reach','focus','tracking'] as $stat) {
    $allocated=callPet('wand_a','wand_allocate',['stat'=>$stat],$newDay+500)['wand']['training'];
    check($allocated[$stat]===4,'Training can raise '.$stat.' above three');
}
$low=pet_wand_bonuses(['reach'=>1,'timing'=>1,'focus'=>1,'tracking'=>1]);
$high=pet_wand_bonuses(['reach'=>1000,'timing'=>1000,'focus'=>1000,'tracking'=>1000]);
check($low===['range'=>5,'early_ms'=>40,'late_ms'=>30,'trailing_range'=>4] &&
    $high===['range'=>34,'early_ms'=>199,'late_ms'=>179,'trailing_range'=>23],'All four attributes provide bounded, diminishing advantages');

$roundHour=$newDay+3600;
foreach (['wand_a','wand_b'] as $cat) {
    callPet($cat,'state',[],$roundHour-1);
    pets_query($db,'UPDATE pet_care SET hunger=100,updated_at=? WHERE user_id=?',[$roundHour-1,$cat]);
}
callPet('wand_a','party_join',['target'=>'wand_b'],$roundHour-1);
$withBonuses=callPet('wand_a','state',[],$roundHour)['wand']['round'];
$stored=pets_query($db,'SELECT * FROM pet_wand_rounds WHERE id=?',[$withBonuses['id']])->fetch(PDO::FETCH_ASSOC);
$cue=pet_wand_beat($stored,0);
$late=$cue['close_ms']-$cue['open_ms']+1;
check(wandTry('wand_a',$withBonuses,0,$late)['hit'] && !wandTry('wand_b',$withBonuses,0,$late)['hit'],
    'Focus extends the closing window for a trained cat');
$cue=pet_wand_beat($stored,1);
$reach=110+$withBonuses['bonuses']['range'];
$trailing=$cue['drift']>0?-(1+$reach):1+$reach;
check(wandTry('wand_a',$withBonuses,1,0,$trailing)['hit'] && !wandTry('wand_b',$withBonuses,1,0,$trailing)['hit'],
    'Tracking adds tolerance behind the moving feather');
$allocated=callPet('wand_a','wand_allocate',['stat'=>'focus'],$roundHour+12)['wand'];
check($allocated['training']['focus']===5 && $allocated['round']['bonuses']===$withBonuses['bonuses'],
    'New attributes remain frozen once a party round starts');

$monthStart=(new DateTimeImmutable('2030-02-01 00:00:00+08:00'))->getTimestamp();
$previousMonth=pet_wand_round($db,'party',auth_random_id(),$monthStart-3600,300);
pet_wand_player($db,$previousMonth,'wand_d');
$monthRound=pet_wand_round($db,'party',auth_random_id(),$monthStart,300);
foreach (['wand_a','wand_b','wand_d'] as $member) pet_wand_player($db,$monthRound,$member);
pets_query($db,'UPDATE pet_wand_scores SET catches=2 WHERE round_id=? AND user_id IN (?,?)',[$monthRound['id'],'wand_a','wand_b']);
$secondWin=pet_wand_round($db,'party',auth_random_id(),$monthStart+3600,300);
foreach (['wand_a','wand_c'] as $member) pet_wand_player($db,$secondWin,$member);
$unfinished=pet_wand_round($db,'party',auth_random_id(),$monthStart+7200,300);
pet_wand_player($db,$unfinished,'wand_d');
$boardTime=$monthStart+7250;
$podium=pet_wand_request($db,'wand_d',['action'=>'podium'],$boardTime*1000);
check($podium['month']==='2030-02' && array_column($podium['leaders'],'user_id')===['wand_a','wand_b','wand_c'] &&
    array_column($podium['leaders'],'wins')===[2,1,1] && isset($podium['leaders'][0]['outfit']['coat']),
    'The current Beijing month podium counts ties once, excludes unfinished and older rounds, and carries appearances');
$monthHistory=pet_wand_request($db,'wand_d',['action'=>'history'],$boardTime*1000)['rounds'];
$newScores=array_column($monthHistory[0]['rankings'],null,'user_id');
$oldScores=array_column($monthHistory[1]['rankings'],null,'user_id');
check($newScores['wand_a']['monthly_first_places']===1 && $newScores['wand_b']['monthly_first_places']===1 &&
    $newScores['wand_d']['monthly_first_places']===0 && $oldScores['wand_d']['monthly_first_places']>0,
    'History shows the tally in each round’s own month and excludes later wins');
