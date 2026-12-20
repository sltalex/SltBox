<?php
declare(strict_types=1);

function partyInteractionRequest(string $actor, string $party, string $kind, int $atMs, array $extra=[]): array {
    global $db;
    return pets_request($db,$actor,$extra+['action'=>'party_interact','party'=>$party,'kind'=>$kind,
        'operation_id'=>auth_random_id()],intdiv($atMs,1000),$atMs);
}

$partyInteractionHour=(int)(new DateTimeImmutable('2031-02-22 10:00:00+08:00'))->getTimestamp();
$interactionTime=$partyInteractionHour+1200;
$interactionMs=$interactionTime*1000;
$interactionCats=['interaction_a','interaction_b','interaction_c','interaction_d','interaction_e','interaction_f'];
foreach (array_merge($interactionCats,['interaction_outside']) as $cat) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$cat,$cat]);
    callPet($cat,'state',[],$interactionTime);
}
$interactionStart=callPet('interaction_a','party_join',['target'=>'interaction_b'],$interactionTime);
$interactionRoom=$interactionStart['party']['id'];
check(count($interactionStart['party']['members'])===2 && !$interactionStart['capabilities']['party_interactions']
    && !isset($interactionStart['party']['interactions']),'A two-cat party works on a server without the interaction migration');
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'prop',$interactionMs,['mode'=>'book']),409);

$db->exec('CREATE TABLE pet_party_interactions(party_id TEXT PRIMARY KEY,state_json TEXT NOT NULL)');
$ready=callPet('interaction_b','state',[],$interactionTime);
check($ready['capabilities']['party_interactions'] && $ready['party']['interactions']['pair']===null
    && !$ready['party']['interactions']['yarn_owned'],'Interaction schema enables an empty state on an existing party');
check(json_encode($ready['party']['interactions']['props'])==='{}','An empty prop map is a JSON object');

$legacyPair=['id'=>'legacy_stack','kind'=>'stack','actor'=>'interaction_a','target'=>'interaction_b',
    'started_ms'=>$interactionMs,'expires_ms'=>$interactionMs+PET_PARTY_PAIR_DURATION_MS];
$clearedLegacy=pet_party_interactions_current(['pair'=>$legacyPair,'touches'=>[],'props'=>[],'yarn'=>null],
    [['user_id'=>'interaction_a','joined_at'=>$interactionTime],['user_id'=>'interaction_b','joined_at'=>$interactionTime]],
    $interactionMs+1,false);
check($clearedLegacy['pair']===null,'Removed stack pairs from existing room state are cleared on read');

callPet('interaction_c','party_join',['target'=>'interaction_a'],$interactionTime+1);
$touchOp=['operation_id'=>auth_random_id(),'target'=>'interaction_b','gesture'=>'chin','pet_x'=>.463];
$touched=partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+1000,$touchOp);
$touches=$touched['party']['interactions']['touches'];
check(count($touches)===1 && $touches[0]['id']===$touchOp['operation_id'] && $touches[0]['actor']==='interaction_a'
    && $touches[0]['target']==='interaction_b' && $touches[0]['kind']==='chin' && $touches[0]['pet_x']===.46,
    'An authenticated touch publishes only its target, gesture and quantized relative position');
check(partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+1100,$touchOp)['party']['interactions']['touches']===$touches,
    'Retrying an interaction operation does not publish it twice');
check(partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+1120,
        $touchOp+['search'=>'changed directory filter'])['party']['interactions']['touches']===$touches,
    'Changing the reply directory filter does not change a retried interaction');
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+1120,
    array_replace($touchOp,['gesture'=>'tail'])),409);
check(partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+1150,
        ['target'=>'interaction_b','gesture'=>'nose'])['party']['interactions']['touches']===$touches,
    'Rapid touch commands are throttled');
check(callPet('interaction_c','state',[],$interactionTime+2)['party']['interactions']['touches']===$touches,
    'An uninvolved third cat can see the same touch');
check(callPet('interaction_outside','state',[],$interactionTime+2)['party']===null,'Outsiders receive no room interaction state');
denied(fn()=>partyInteractionRequest('interaction_outside',$interactionRoom,'touch',$interactionMs+2000,
    ['target'=>'interaction_b','gesture'=>'head']),409);
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+2000,
    ['target'=>'interaction_outside','gesture'=>'head']),409);
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'touch',$interactionMs+2000,
    ['target'=>'interaction_b','gesture'=>'head','pet_x'=>1.01]),400);
check(callPet('interaction_b','state',[],$interactionTime+6)['party']['interactions']['touches']===[],'Touches expire exactly after five seconds');

foreach (array_slice($interactionCats,3) as $offset=>$cat) callPet($cat,'party_join',['target'=>'interaction_a'],$interactionTime+7+$offset);
check(count(callPet('interaction_f','state',[],$interactionTime+9)['party']['members'])===6,'A six-cat party supports the interaction state');
foreach (['cushion','book','scratcher'] as $offset=>$mode) {
    $cat=$interactionCats[$offset];
    $prop=partyInteractionRequest($cat,$interactionRoom,'prop',$interactionMs+10000,['mode'=>$mode]);
    check($prop['party']['interactions']['props']->$cat===$mode,'A participant selects their own room-scoped prop');
}
check(count((array)callPet('interaction_f','state',[],$interactionTime+10)['party']['interactions']['props'])===3,
    'Every participant sees the selected props');
denied(fn()=>partyInteractionRequest('interaction_f',$interactionRoom,'prop',$interactionMs+10000,['mode'=>'cafe']),400);
$paired=partyInteractionRequest('interaction_b',$interactionRoom,'pair',$interactionMs+11000,
    ['target'=>'interaction_d','mode'=>'cotype'])['party']['interactions']['pair'];
check($paired['kind']==='cotype' && $paired['actor']==='interaction_b' && $paired['target']==='interaction_d'
    && $paired['expires_ms']===null && $paired['started_ms']===$interactionMs+12300,'A common co-type pair has a synchronized start and persists');
check(callPet('interaction_f','state',[],$interactionTime+13)['party']['interactions']['pair']===$paired,'The shared keyboard pair is visible to all peers');
denied(fn()=>partyInteractionRequest('interaction_c',$interactionRoom,'pair_end',$interactionMs+13000,['pair'=>$paired['id']]),403);
denied(fn()=>partyInteractionRequest('interaction_d',$interactionRoom,'pair_end',$interactionMs+13000,['pair'=>'wrong']),409);
denied(fn()=>partyInteractionRequest('interaction_d',$interactionRoom,'pair_end',$interactionMs+13000),400);
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'pair',$interactionMs+13000,
    ['target'=>'interaction_f','mode'=>'beside']),409);
$unpaired=partyInteractionRequest('interaction_d',$interactionRoom,'pair_end',$interactionMs+14000,['pair'=>$paired['id']]);
check($unpaired['party']['interactions']['pair']===null,'Either participant can end their pair');
$sharedOperation=auth_random_id();
$firstPair=partyInteractionRequest('interaction_a',$interactionRoom,'pair',$interactionMs+14100,
    ['target'=>'interaction_b','mode'=>'beside','operation_id'=>$sharedOperation])['party']['interactions']['pair'];
partyInteractionRequest('interaction_a',$interactionRoom,'pair_end',$interactionMs+14200,['pair'=>$firstPair['id']]);
$secondPair=partyInteractionRequest('interaction_b',$interactionRoom,'pair',$interactionMs+14300,
    ['target'=>'interaction_a','mode'=>'beside','operation_id'=>$sharedOperation])['party']['interactions']['pair'];
check($secondPair['id']!==$firstPair['id'],'Separate accounts can reuse an operation ID without reusing a pair identity');
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'pair_end',$interactionMs+14400,['pair'=>$firstPair['id']]),409);
partyInteractionRequest('interaction_a',$interactionRoom,'pair_end',$interactionMs+14500,['pair'=>$secondPair['id']]);
foreach (['groom','fight','beside'] as $offset=>$mode) {
    $pair=partyInteractionRequest('interaction_a',$interactionRoom,'pair',$interactionMs+15000+$offset*2000,
        ['target'=>'interaction_b','mode'=>$mode])['party']['interactions']['pair'];
    check($pair['kind']===$mode && ($mode==='beside' ? $pair['expires_ms']===null
        : $pair['expires_ms']-$pair['started_ms']===PET_PARTY_PAIR_DURATION_MS),'Each manual duo mode has the expected lifetime');
    partyInteractionRequest('interaction_a',$interactionRoom,'pair_end',$interactionMs+16000+$offset*2000,['pair'=>$pair['id']]);
}

denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'yarn_start',$interactionMs+24000),409);
pets_query($db,'INSERT INTO pet_inventory(user_id,item_id,quantity) VALUES(?,?,?)',['interaction_a','wool_ball',1]);
$ballStart=partyInteractionRequest('interaction_a',$interactionRoom,'yarn_start',$interactionMs+25000);
$ball=$ballStart['party']['interactions']['yarn'];
check($ballStart['party']['interactions']['yarn_owned'] && $ball['to']==='interaction_b' && $ball['turn']===1
    && $ball['ready_ms']-$ball['started_ms']===480 && !isset($ball['to_joined_at']),'Only an owner opens play and the ball goes to the next arrival');
denied(fn()=>partyInteractionRequest('interaction_b',$interactionRoom,'yarn_pass',$ball['ready_ms']-1,
    ['ball'=>$ball['id'],'turn'=>$ball['turn']]),409);
denied(fn()=>partyInteractionRequest('interaction_c',$interactionRoom,'yarn_pass',$ball['ready_ms'],
    ['ball'=>$ball['id'],'turn'=>$ball['turn']]),409);
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'pair',$ball['ready_ms'],
    ['target'=>'interaction_f','mode'=>'beside']),409);
$ballPassOp=['ball'=>$ball['id'],'turn'=>$ball['turn'],'operation_id'=>auth_random_id()];
$pass=partyInteractionRequest('interaction_b',$interactionRoom,'yarn_pass',$ball['ready_ms'],$ballPassOp);
$secondBall=$pass['party']['interactions']['yarn'];
check(!$pass['party']['interactions']['yarn_owned'] && $secondBall['from']==='interaction_b' && $secondBall['to']==='interaction_c'
    && $secondBall['turn']===2 && $secondBall['id']===$ball['id'],'A non-owner receiver advances the same ball once');
check(partyInteractionRequest('interaction_b',$interactionRoom,'yarn_pass',$ball['ready_ms']+1,$ballPassOp)['party']['interactions']['yarn']===$secondBall,
    'Duplicate passage returns the same round');
denied(fn()=>partyInteractionRequest('interaction_b',$interactionRoom,'yarn_pass',$ball['ready_ms']+2,
    ['ball'=>$ball['id'],'turn'=>$ball['turn']]),409);
$leaveMs=$interactionMs+28925;
pets_request($db,'interaction_c',['action'=>'party_leave','party'=>$interactionRoom,'operation_id'=>auth_random_id()],$interactionTime+28,$leaveMs);
$reroute=pets_request($db,'interaction_f',['action'=>'state'],$interactionTime+28,$leaveMs)['party']['interactions'];
check($reroute['yarn']['from']==='interaction_c' && $reroute['yarn']['to']==='interaction_d' && $reroute['yarn']['turn']===3
    && $reroute['yarn']['started_ms']===$leaveMs+PET_PARTY_SYNC_LEAD_MS
    && !isset($reroute['props']->interaction_c),'A departing receiver is skipped with the full animation lead and their chosen prop is removed');
callPet('interaction_c','party_join',['target'=>'interaction_a'],$interactionTime+29);
check(!isset(callPet('interaction_c','state',[],$interactionTime+29)['party']['interactions']['props']->interaction_c),
    'Returning to the party does not restore the old prop');
$timeout=$reroute['yarn']['expires_ms'];
check(pets_request($db,'interaction_f',['action'=>'state'],intdiv($timeout,1000),$timeout)['party']['interactions']['yarn']===null,
    'The ball expires ten seconds after it lands when no one sends it');
check(callPet('interaction_a','state',[],$interactionTime+42)['inventory']->wool_ball===1
    && callPet('interaction_b','state',[],$interactionTime+42)['me']['coins']===20,'Passing does not consume inventory or award currency');

$temporary=partyInteractionRequest('interaction_a',$interactionRoom,'pair',$interactionMs+43000,
    ['target'=>'interaction_b','mode'=>'groom'])['party']['interactions']['pair'];
$expires=$temporary['expires_ms'];
check(pets_request($db,'interaction_f',['action'=>'state'],intdiv($expires-1,1000),$expires-1)['party']['interactions']['pair']===$temporary
    && pets_request($db,'interaction_f',['action'=>'state'],intdiv($expires,1000),$expires)['party']['interactions']['pair']===null,
    'A temporary pair clears on its expiry instead of interfering with subsequent interactions');

$nextHourMs=($partyInteractionHour+3600)*1000;
$countdownMs=$nextHourMs-PET_WAND_PARTY_COUNTDOWN_SECONDS*1000;
$countdownPair=partyInteractionRequest('interaction_a',$interactionRoom,'pair',$countdownMs-2000,
    ['target'=>'interaction_b','mode'=>'beside']);
check($countdownPair['party']['interactions']['pair']!==null,'Pairs can start before the countdown');
$countdown=pets_request($db,'interaction_f',['action'=>'state'],intdiv($countdownMs,1000),$countdownMs);
check($countdown['wand']['round']['mode']==='party' && $countdown['party']['interactions']['pair']===null
    && isset($countdown['party']['interactions']['props']->interaction_a),'The official countdown clears play and preserves props');
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'yarn_start',$countdownMs),409);
denied(fn()=>partyInteractionRequest('interaction_a',$interactionRoom,'touch',$nextHourMs+2000,
    ['target'=>'interaction_b','gesture'=>'tail']),409);
$afterRoundMs=$nextHourMs+PET_WAND_PARTY_SECONDS*1000;
$afterRound=partyInteractionRequest('interaction_a',$interactionRoom,'pair',$afterRoundMs,
    ['target'=>'interaction_b','mode'=>'cotype']);
check($afterRound['party']['interactions']['pair']['kind']==='cotype','The room accepts new interactions at the end of the wand round');
callPet('interaction_b','party_leave',['party'=>$interactionRoom],intdiv($afterRoundMs,1000)+2);
check(callPet('interaction_a','state',[],intdiv($afterRoundMs,1000)+2)['party']['interactions']['pair']===null,
    'When either paired cat leaves, the pair is removed for remaining members');
foreach (['interaction_f','interaction_e','interaction_d','interaction_c'] as $cat) {
    callPet($cat,'party_leave',['party'=>$interactionRoom],intdiv($afterRoundMs,1000)+3);
}
check(pets_query($db,'SELECT COUNT(*) FROM pet_party_interactions WHERE party_id=?',[$interactionRoom])->fetchColumn()==0,
    'A dissolved party removes its interaction state');
