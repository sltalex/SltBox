<?php
declare(strict_types=1);
define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__).'/api/_app/bootstrap.php';
require dirname(__DIR__).'/api/_app/pets.php';

$db=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$db->exec('
 CREATE TABLE pet_social_lock(id INT PRIMARY KEY); INSERT INTO pet_social_lock VALUES(1);
 CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,status TEXT DEFAULT "active");
 CREATE TABLE pet_profiles(user_id TEXT PRIMARY KEY,name TEXT);
 CREATE TABLE pet_operations(user_id TEXT,operation_id TEXT,body_hash TEXT,created_at INT,PRIMARY KEY(user_id,operation_id));
 CREATE TABLE pet_events(id TEXT PRIMARY KEY,sender TEXT,recipient TEXT,kind TEXT,created_at INT);
 CREATE TABLE pet_water_preferences(user_id TEXT PRIMARY KEY,prefs_json TEXT NOT NULL);
 CREATE TABLE pet_water_entries(user_id TEXT,entry_id TEXT,local_day TEXT,local_time TEXT,ml INT,recorded_at INT,PRIMARY KEY(user_id,entry_id));
 CREATE TABLE pet_water_nudges(id TEXT PRIMARY KEY,sender TEXT,recipient TEXT,created_at INT,replied_at INT NULL);
 INSERT INTO auth_users(id,username) VALUES("alice","alice"),("bob","bob"),("other","other");
 INSERT INTO pet_profiles VALUES("alice","橘猫"),("bob","奶牛猫"),("other","布偶猫");
');
if (pet_water_available($db)) throw new RuntimeException('Incomplete schema advertised support');
$db->exec('ALTER TABLE pet_water_nudges ADD COLUMN snoozed_until INT NULL;
 ALTER TABLE pet_water_nudges ADD COLUMN ignored_at INT NULL;');
$now=1806300000;
$checks=0;
function water_check(bool $condition, string $message): void {
    global $checks;
    if (!$condition) throw new RuntimeException($message);
    $checks++;
}
function sync_water(string $user,array $ops=[]): array {
    global $db,$now;
    $body=api_decode_body(json_encode(['owner'=>$user,'ops'=>$ops], JSON_THROW_ON_ERROR),65_536);
    return pet_water_sync($db,$user,$body,$now);
}
function operation(string $kind,array $fields=[]): array {
    return ['id'=>bin2hex(random_bytes(16)),'kind'=>$kind]+$fields;
}
function drink(int $ml, ?string $nudge=null): array {
    global $now;
    $op=operation('add');
    $op['entry']=['id'=>$op['id'],'day'=>gmdate('Y-m-d',$now),'t'=>'13:30','ml'=>$ml,'at'=>$now*1000];
    if ($nudge!==null) $op['nudge']=$nudge;
    return $op;
}

$prefs=operation('prefs',['prefs'=>['goalMl'=>1600,'cupMl'=>200]]);
$first=drink(200); $second=drink(100);
sync_water('alice',[$prefs,$first]);
sync_water('alice',[$second]);
$state=sync_water('alice',[$first]);
water_check($state['prefs']['goalMl']===1600 && array_sum(array_column($state['entries'],'ml'))===300,'Devices read shared goal and merge distinct records; retry is idempotent');
water_check(sync_water('bob')['entries']===[] && sync_water('bob')['prefs']===null,'Foreign accounts cannot read goal or records');
try {
    pet_water_sync($db,'bob',['owner'=>'alice','ops'=>[$second]],$now);
    throw new RuntimeException('Queued request was accepted after an account switch');
} catch (ApiError $error) { water_check($error->httpStatus===403,'Pending operations cannot run under a new account'); }
sync_water('bob',[operation('remove',['ids'=>[$first['id']]])]);
water_check(count(sync_water('alice')['entries'])===2,'Foreign record deletion is ignored');

pet_water_send_nudge($db,'alice','bob',$now);
$nudge=sync_water('bob')['nudges'][0];
water_check($nudge['sender_name']==='橘猫' && sync_water('other')['nudges']===[],'Nudge reaches only the chosen offline or online recipient');
$sent=sync_water('alice')['sent'][0];
water_check($sent['status']==='pending' && $sent['recipient_name']==='奶牛猫' && sync_water('other')['sent']===[],'Only the sender can see the pending sent reminder');
try { pet_water_send_nudge($db,'alice','bob',$now+60); throw new RuntimeException('Repeated nudge allowed'); }
catch (ApiError $e) { water_check($e->httpStatus===429,'Repeated pair is rate-limited'); }

$invalid=drink(250,$nudge['id']);
$rejected=sync_water('other',[$invalid]);
water_check(isset($rejected['errors']->{$invalid['id']}) && $rejected['entries']===[],'Third party cannot reply or create a linked drink');
$snooze=operation('handle_nudge',['nudge'=>$nudge['id'],'decision'=>'snooze','until'=>$now+900]);
water_check(isset(sync_water('alice',[$snooze])['errors']->{$snooze['id']}),'Sender cannot snooze the recipient notification');
sync_water('bob',[$snooze]);
$now+=10;
$snoozed=sync_water('bob',[$snooze]);
water_check($snoozed['nudges'][0]['snoozed_until']===$snooze['until'] && $snoozed['entries']===[],
    'Snooze time survives a retry without creating a drink');
water_check(sync_water('alice')['sent'][0]['status']==='pending','Snoozed reminder stays pending for sender');
$reply=drink(250,$nudge['id']);
sync_water('bob',[$reply]); $retried=sync_water('bob',[$reply]);
water_check(count($retried['entries'])===1 && $retried['nudges']===[],'Reply adds a single drink and consumes the nudge');
water_check((int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE kind='water_reply' AND sender='bob' AND recipient='alice'")->fetchColumn()===1,'Exactly one receipt, with participant IDs only');
water_check(sync_water('alice')['sent'][0]['status']==='replied','Sender sees the reply status');
$duplicate=drink(250,$nudge['id']);
water_check(isset(sync_water('bob',[$duplicate])['errors']->{$duplicate['id']}),'A second device cannot record the same reply twice');

pet_water_send_nudge($db,'other','bob',$now);
$otherNudge=sync_water('bob')['nudges'][0];
$ignore=operation('handle_nudge',['nudge'=>$otherNudge['id'],'decision'=>'ignore']);
water_check(isset(sync_water('other',[$ignore])['errors']->{$ignore['id']}),'Only the recipient can dismiss a reminder');
sync_water('bob',[$ignore]);
$ignored=sync_water('bob',[$ignore]);
water_check($ignored['nudges']===[] && count($ignored['entries'])===1 && sync_water('other')['sent'][0]['status']==='ignored',
    'Ignoring is idempotent and shares a status without changing the water log');
$lateReply=drink(250,$otherNudge['id']);
water_check(isset(sync_water('bob',[$lateReply])['errors']->{$lateReply['id']}),'An ignored reminder cannot create a drink on another device');

pet_water_send_nudge($db,'other','alice',$now-604800);
$expired=sync_water('other')['sent'][1];
water_check($expired['recipient_name']==='橘猫' && $expired['status']==='expired' && sync_water('alice')['nudges']===[],
    'Expiry is consistent in sender history and recipient inbox');
$lateIgnore=operation('handle_nudge',['nudge'=>$expired['id'],'decision'=>'ignore']);
water_check(isset(sync_water('alice',[$lateIgnore])['errors']->{$lateIgnore['id']}),'Expired state cannot be replaced by a late dismiss');

sync_water('bob',[operation('prefs',['prefs'=>['allowNudges'=>false]])]);
try { pet_water_send_nudge($db,'other','bob',$now); throw new RuntimeException('Muted nudge allowed'); }
catch (ApiError $e) { water_check($e->httpStatus===409,'Recipients can mute incoming reminders'); }
sync_water('alice',[operation('remove',['ids'=>[$first['id']]])]);
$seed=operation('seed',['prefs'=>['goalMl'=>2500],'entries'=>[$first['entry']]]);
$state=sync_water('alice',[$seed]);
water_check($state['prefs']['goalMl']===1600 && count($state['entries'])===1,'Legacy reimport respects cloud preferences and deleted entries');

$db->exec('
 CREATE TABLE pet_water_goals(user_id TEXT,effective_day TEXT,goal_ml INT,PRIMARY KEY(user_id,effective_day));
 CREATE TABLE pet_water_clinks(session_id TEXT,user_id TEXT,PRIMARY KEY(session_id,user_id));
 CREATE TABLE pet_sessions(id TEXT PRIMARY KEY,sender TEXT,recipient TEXT,kind TEXT,status TEXT,expires_at INT);
');
function sync_water_extended(string $user,array $ops=[],?array $ledger=null,int $version=3): array {
    global $db,$now;
    $body=api_decode_body(json_encode([
        'owner'=>$user,'version'=>$version,'today'=>gmdate('Y-m-d',$now),'ops'=>$ops,'ledger'=>$ledger,
    ],JSON_THROW_ON_ERROR),65536);
    return pet_water_sync($db,$user,$body,$now);
}

$today=gmdate('Y-m-d',$now);
$yesterday=pet_water_day_shift($today,-1);
$lastMonth=pet_water_day_shift($today,-30);
$backfill=drink(1800);
$backfill['entry']['day']=$lastMonth;
$backfill['entry']['at']=0;
$patch=operation('prefs',['prefs'=>['goalMl'=>2100,'quietStart'=>'21:15','quietEnd'=>'06:30']]);
$ledger=['id'=>bin2hex(random_bytes(16)),'from'=>$lastMonth,'to'=>$today];
$state=sync_water_extended('alice',[$patch,$backfill],$ledger);
water_check($state['prefs']['quietStart']==='21:15' && $state['prefs']['quietEnd']==='06:30','Custom quiet hours persist');
water_check($state['goals'][$yesterday]===1600 && $state['goals'][$today]===2100 &&
    $state['ledger']['goals'][$lastMonth]===1600,'An updated target preserves earlier dates and ledger targets');
water_check(count($state['entries'])===1 && count($state['ledger']['entries'])===2,'Date-range history returns a backfill outside the recent snapshot');
$edit=operation('edit',['entry'=>array_replace($backfill['entry'],['ml'=>1950,'t'=>'19:05'])]);
water_check(isset(sync_water_extended('other',[$edit])['errors']->{$edit['id']}),'Another account cannot edit a private entry');
$changed=sync_water_extended('alice',[$edit,$edit],$ledger);
$oldEntry=$changed['ledger']['entries'][0];
water_check($oldEntry['ml']===1950 && $oldEntry['t']==='19:05','Single record edit persists and replays safely');
$oversized=array_replace($ledger,['from'=>pet_water_day_shift($lastMonth,-1)]);
$state=sync_water_extended('alice',[],$oversized);
water_check(($state['ledger_error']['id']??null)===$ledger['id'] && count($state['entries'])===1,'An invalid range leaves routine sync available');
$delete=operation('remove',['ids'=>[$backfill['entry']['id']]]);
water_check(count(sync_water_extended('alice',[$delete],$ledger)['ledger']['entries'])===1,'Historical row can be deleted individually');

$db->exec("INSERT INTO auth_users(id,username,status) VALUES('no_cat','no_cat','active'),('disabled','disabled','disabled');
    INSERT INTO pet_profiles VALUES('disabled','停用猫咪');");
$chinaToday=gmdate('Y-m-d',$now+8*3600);
$historic=drink(1600);
$historic['entry']['day']=$yesterday;
sync_water_extended('alice',[$historic]);
foreach (['bob','no_cat','disabled'] as $account) {
    $cup=drink(2000);
    $cup['entry']['day']=$chinaToday;
    sync_water_extended($account,[$cup]);
}
$community=sync_water_extended('alice')['community'];
water_check($community['cat_count']===3 && $community===sync_water_extended('other')['community'],
    'All active cat profiles are counted without membership rows, including cats with no water records');
water_check(count($community['days'])===7 && $community['days'][0]['day']===pet_water_day_shift($chinaToday,-6) &&
    $community['days'][6]===['day'=>$chinaToday,'met'=>1],
    'Rolling progress includes today and excludes accounts with no cat and disabled accounts');
$byDate=array_column($community['days'],'met','day');
water_check($byDate[$yesterday]===1 && $community['days'][0]['met']===0 &&
    array_keys($community)===['cat_count','days'],
    'Progress uses the historical goal and exposes counts only');
$legacy=operation('group_join',['code'=>'FFFFFFFF']);
$oldClient=sync_water_extended('other',[$legacy],null,2);
water_check(isset($oldClient['errors']->{$legacy['id']}) && !isset($oldClient['community']) && isset($oldClient['goals']),
    'Legacy group operations are rejected and ledger sync remains compatible');

$todayCup=drink(250);
$todayCup['entry']['day']=$chinaToday;
$nextDayCup=drink(150);
$nextDayCup['entry']['day']=pet_water_day_shift($chinaToday,1);
$todayState=sync_water_extended('alice',[$todayCup,$todayCup,$nextDayCup],null,4);
$publicTotals=['day'=>$chinaToday,'cats'=>[['name'=>'奶牛猫','ml'=>2250],['name'=>'橘猫','ml'=>350]]];
// Use the previously saved entries on the same date, even if fixtures run across midnight in China.
$aliceTotal=(int)pets_query($db,'SELECT SUM(ml) FROM pet_water_entries WHERE user_id=? AND local_day=?',['alice',$chinaToday])->fetchColumn();
$bobTotal=(int)pets_query($db,'SELECT SUM(ml) FROM pet_water_entries WHERE user_id=? AND local_day=?',['bob',$chinaToday])->fetchColumn();
$publicTotals['cats'][0]['ml']=$bobTotal;
$publicTotals['cats'][1]['ml']=$aliceTotal;
water_check($todayState['today_cats']===$publicTotals && !isset($todayState['community']),
    'Today view returns only per-cat totals for the current China date and counts a retry once');
$bobView=sync_water_extended('bob',[],null,4);
water_check($bobView['today_cats']===$publicTotals && !in_array($todayCup['id'],array_column($bobView['entries'],'id'),true),
    'The same shared totals are visible to other cats without sharing individual entries');
water_check(sync_water_extended('no_cat',[],null,4)['today_cats']['cats']===[],
    'Accounts without a cat do not see named cat totals');

$visit=bin2hex(random_bytes(16));
pets_query($db,'INSERT INTO pet_sessions VALUES(?,?,?,?,?,?)',[$visit,'alice','bob','visit','active',$now+60]);
water_check(count(sync_water_extended('alice')['visits'])===1 && sync_water_extended('other')['visits']===[],'Active visit is offered only to participants');
$cup=drink(200);
$cup['kind']='clink';
$cup['session']=$visit;
water_check(isset(sync_water_extended('other',[$cup])['errors']->{$cup['id']}),'An unrelated account cannot clink');
$clink=sync_water_extended('alice',[$cup,$cup]);
water_check(count(array_filter($clink['entries'],static fn(array $entry):bool=>$entry['id']===$cup['id']))===1 && $clink['visits']===[] &&
    count(sync_water_extended('bob')['visits'])===1,'Clinking records one cup for the actor and leaves the other participant able to clink');
water_check((int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE kind='water_clink' AND sender='alice' AND recipient='bob'")->fetchColumn()===1,
    'Clink emits one event to the other participant');
$now+=60;
water_check(sync_water_extended('bob')['visits']===[],'Expired visits disappear from clink options');
printf("PASS %d water sync and sharing checks\n",$checks);
