<?php
declare(strict_types=1);
define('DESKBOX_API_ENTRY',true);
require dirname(__DIR__).'/api/_app/bootstrap.php';
require dirname(__DIR__).'/api/_app/pets.php';
$db=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$db->exec('CREATE TABLE auth_users(id TEXT PRIMARY KEY,username TEXT,status TEXT DEFAULT "active"); CREATE TABLE pet_social_lock(id INT PRIMARY KEY); INSERT INTO pet_social_lock VALUES(1);
CREATE TABLE pet_profiles(user_id TEXT PRIMARY KEY,friend_code TEXT UNIQUE,name TEXT,outfit_json TEXT,revision INT DEFAULT 0,coins INT DEFAULT 20,reward_day TEXT DEFAULT "");
CREATE TABLE pet_friends(pair_id TEXT PRIMARY KEY,requester TEXT,recipient TEXT,status TEXT);
CREATE TABLE pet_sessions(id TEXT PRIMARY KEY,kind TEXT,sender TEXT,recipient TEXT,status TEXT,expires_at INT,duration_seconds INT,started_at INT DEFAULT 0,return_chest_id TEXT NULL);
CREATE TABLE pet_operations(user_id TEXT,operation_id TEXT,body_hash TEXT,created_at INT,PRIMARY KEY(user_id,operation_id));
CREATE TABLE pet_events(id TEXT PRIMARY KEY,sender TEXT,recipient TEXT,kind TEXT,created_at INT);');
$db->exec('CREATE TABLE pet_care(user_id TEXT PRIMARY KEY,experience INT DEFAULT 0,hunger INT DEFAULT 60,mood INT DEFAULT 70,updated_at INT,last_play_at INT DEFAULT 0,badge TEXT DEFAULT "",effect TEXT DEFAULT "",effects_json TEXT DEFAULT NULL,effect_counts_json TEXT DEFAULT NULL,effect_palettes_json TEXT DEFAULT NULL,impact TEXT DEFAULT "",cursor_effect TEXT DEFAULT "",pickup_next_at INT DEFAULT 0);
CREATE TABLE pet_inventory(user_id TEXT,item_id TEXT,quantity INT,PRIMARY KEY(user_id,item_id));
CREATE TABLE pet_presence(user_id TEXT PRIMARY KEY,last_seen_at INT);
CREATE TABLE pet_party_members(user_id TEXT PRIMARY KEY,party_id TEXT,joined_at INT,settled_at INT);
CREATE TABLE pet_input_activity(user_id TEXT PRIMARY KEY,home_id TEXT,epoch TEXT,seq BIGINT,typing INT,mouse INT,updated_at INT);');
$db->exec('CREATE TABLE aquarium_profiles(user_id TEXT PRIMARY KEY,initialized INT DEFAULT 0,coins INT DEFAULT 0,scene_json TEXT,created_at TEXT,updated_at TEXT);
CREATE TABLE aquarium_wallet_entries(user_id TEXT,operation_id TEXT,delta INT,balance INT,reason TEXT,item_id TEXT,created_at TEXT,PRIMARY KEY(user_id,operation_id));');
$db->exec('CREATE TABLE pet_desktop_pickups(id TEXT PRIMARY KEY,user_id TEXT,kind TEXT,slot INT,spawned_at INT,expires_at INT,collected_at INT NULL,reward_coins INT NULL);');
foreach(['a','b','c'] as $id) pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);
$now=1806300000; $checks=0;
function check(bool $condition,string $message): void { global $checks; if(!$condition) throw new RuntimeException($message); $checks++; }
function callPet(string $user,string $action,array $data=[],?int $time=null): array {
 global $db,$now; return pets_request($db,$user,['action'=>$action,'operation_id'=>bin2hex(random_bytes(16))]+$data+($action==='buy'?['currency'=>'account_coins']:[]),$time??$now);
}
function denied(callable $f,int $status): void { try{$f();}catch(ApiError $e){check($e->httpStatus===$status,'Wrong error '.$e->getMessage());return;}throw new RuntimeException('Unauthorized action succeeded'); }
$a=callPet('a','state'); $b=callPet('b','state');
check($a['me']['friend_code']!==$b['me']['friend_code'],'Unique friend codes');
check(callPet('a','state')['directory'][0]['user_id']==='b','Cats visible without friend relationship');
check(count(callPet('a','browse',['search'=>'b'])['directory'])===1,'Account search');
check(count(callPet('a','browse',['search'=>'%'])['directory'])===0,'Search wildcards escaped');
denied(fn()=>callPet('a','friend_request',['code'=>$b['me']['friend_code']]),409);
denied(fn()=>callPet('a','gift',['target'=>'a']),400);
denied(fn()=>callPet('a','gift',['target'=>'missing']),404);
$gift=['action'=>'gift','operation_id'=>str_repeat('1',32),'target'=>'b'];
$r=pets_request($db,'a',$gift,$now); $again=pets_request($db,'a',$gift,$now);
check($r['me']['coins']===17 && $again['me']['coins']===17,'Idempotent gift debit');
check(callPet('b','state')['me']['coins']===23,'Atomic gift credit');
denied(fn()=>pets_request($db,'a',array_replace($gift,['action'=>'wave']),$now),409);
$beforeHelpA=callPet('a','state');
$beforeHelpB=callPet('b','state');
pets_query($db,'UPDATE pet_profiles SET coins=10 WHERE user_id=?',['a']);
pets_query($db,'UPDATE pet_care SET hunger=40,mood=50 WHERE user_id=?',['a']);
pets_query($db,'UPDATE pet_care SET hunger=45,mood=60 WHERE user_id=?',['b']);
$helpFish=['action'=>'feed_friend_fish','operation_id'=>str_repeat('2',32),'target'=>'b'];
$helped=pets_request($db,'a',$helpFish,$now);
$helpRetry=pets_request($db,'a',$helpFish,$now);
$helpedTarget=callPet('b','state');
check($helped['me']['coins']===7 && $helpRetry['me']['coins']===7,'Helping another cat costs three fish once');
check($helped['me']['care']['mood']===51 && $helpedTarget['me']['care']['hunger']===55,'Helping feeds ten hunger and raises feeder mood by one');
check(pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='a' AND recipient='b' AND kind='feed_friend_fish'")->fetchColumn()==1,'Helping another cat records one feed event');
pets_query($db,'UPDATE pet_profiles SET coins=2 WHERE user_id=?',['a']);
$shortBefore=callPet('a','state');
denied(fn()=>callPet('a','feed_friend_fish',['target'=>'b']),409);
check(callPet('a','state')['me']['coins']===$shortBefore['me']['coins'],'Insufficient helper fish are not charged');
pets_query($db,'UPDATE pet_profiles SET coins=10 WHERE user_id=?',['a']);
pets_query($db,'UPDATE pet_care SET hunger=100 WHERE user_id=?',['b']);
$fullBefore=callPet('a','state');
denied(fn()=>callPet('a','feed_friend_fish',['target'=>'b']),409);
check(callPet('a','state')['me']['coins']===$fullBefore['me']['coins'],'Feeding a full cat does not charge fish');
pets_query($db,'UPDATE pet_care SET hunger=45 WHERE user_id=?',['b']);
pets_query($db,'UPDATE pet_profiles SET coins=20 WHERE user_id=?',['a']);
$daily=callPet('a','daily'); check(callPet('a','daily')['me']['coins']===$daily['me']['coins'],'Daily reward once per day');
$v=callPet('a','visit',['target'=>'b']); $session=$v['sessions'][0]['id'];
check($v['sessions'][0]['status']==='active','Visit starts immediately without consent');
check($v['sessions'][0]['expires_at']===$now+600,'Visit lasts ten minutes');
denied(fn()=>callPet('c','session_end',['session'=>$session]),403);
check(callPet('b','state')['sessions'][0]['status']==='active','Recipient immediately sees visit');
callPet('a','wave',['target'=>'b']); denied(fn()=>callPet('a','highfive',['target'=>'b']),429);
callPet('b','session_end',['session'=>$session]); check(count(callPet('a','state')['sessions'])===0,'Either participant can end');
$v=callPet('a','visit',['target'=>'b']); $expired=$v['sessions'][0]['id'];
$after=callPet('a','state',[],$now+601);check(count($after['sessions'])===0,'Expired visits disappear');
$now+=610;
callPet('b','state');
$f=callPet('a','focus',['target'=>'b']);$focus=$f['sessions'][0]['id'];
check($f['sessions'][0]['status']==='active','Focus starts without confirmation');
$before=callPet('a','state')['me']['coins'];
check(callPet('a','state',[],$now+1499)['me']['coins']===$before,'No early focus reward');
check(callPet('a','state',[],$now+1500)['me']['coins']===$before+10,'Focus reward at server deadline');
check(callPet('a','state',[],$now+1501)['me']['coins']===$before+10,'Focus completion rewarded once');
check(callPet('a','state',[],$now+1501)['me']['care']['experience']===15,'Focus experience awarded once');
check(callPet('b','state',[],$now+1501)['me']['care']['experience']===15,'Both focus participants gain experience');
$now+=1600;
callPet('b','state');
$r=callPet('a','profile',['revision'=>0,'name'=>'闃跨尗','outfit'=>(object)['coat'=>'orange','cats'=>[]]]);
check($r['me']['revision']===1 && $r['me']['outfit']['coat']==='orange','Appearance persists with revision');
denied(fn()=>callPet('a','profile',['revision'=>0,'outfit'=>(object)['coat'=>'black','cats'=>[]]]),409);
check(callPet('b','state')['me']['outfit']['coat']==='tuxedo','Account appearance isolation');
denied(fn()=>callPet('a','profile',['revision'=>1,'outfit'=>(object)['coat'=>'missing','cats'=>[]]]),400);
$f=callPet('a','focus',['target'=>'b']);
denied(fn()=>callPet('b','focus',['target'=>'a']),409);
callPet('b','session_end',['session'=>$f['sessions'][0]['id']]);check(count(callPet('a','state')['sessions'])===0,'Either participant can end focus');
denied(fn()=>callPet('a','wave',['target'=>'b']),400);
$balance=callPet('a','state')['me']['coins'];$now+=2000;check(callPet('a','state')['me']['coins']===$balance,'Ended focus does not reward');
check(callPet('a','state')['directory'][0]['presence']==='offline','Inactive account is offline after timeout');
denied(fn()=>callPet('a','visit',['target'=>'b']),409);
denied(fn()=>callPet('a','focus',['target'=>'b']),409);
$offlineGift=callPet('a','gift',['target'=>'b']);check(count($offlineGift['sessions'])===0,'Offline gift allowed without creating session');
callPet('b','state');check(callPet('a','state')['directory'][0]['presence']==='online','Heartbeat makes account online');
$v=callPet('a','visit',['target'=>'b']);check(callPet('a','state')['directory'][0]['presence']==='busy','Active session marks busy');
callPet('b','session_end',['session'=>$v['sessions'][0]['id']]);
check(callPet('a','state')['account_wallet']===['initialized'=>false,'coins'=>0,'currency'=>'account_coins'],'Missing wallet has no spendable coins');
denied(fn()=>callPet('a','buy',['item'=>'fish_meal']),409);
pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,1,10000)',['a']);
pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,0,100)',['b']);
denied(fn()=>callPet('b','buy',['item'=>'fish_meal']),409);
check(callPet('b','state')['account_wallet']['coins']===0,'Uninitialized wallet cannot be spent');
pets_query($db,'UPDATE aquarium_profiles SET initialized=1,coins=0 WHERE user_id=?',['b']);
denied(fn()=>callPet('a','buy',['item'=>'fish_meal','currency'=>'fish']),409);
denied(fn()=>pets_request($db,'a',['action'=>'buy','item'=>'fish_meal','operation_id'=>str_repeat('0',32)],$now),409);
$before=callPet('a','state');
$buy=['action'=>'buy','item'=>'fish_meal','currency'=>'account_coins','operation_id'=>str_repeat('6',32)];
$bought=pets_request($db,'a',$buy,$now);$retry=pets_request($db,'a',$buy,$now);
check($bought['account_wallet']['coins']===9980 && $retry['account_wallet']['coins']===9980 && $retry['inventory']->fish_meal===1,'Purchase atomic and idempotent');
check($bought['me']['coins']===$before['me']['coins'],'Shop does not spend fish');
$entry=pets_query($db,'SELECT * FROM aquarium_wallet_entries WHERE user_id=?',['a'])->fetch(PDO::FETCH_ASSOC);
check((int)$entry['delta']===-20 && (int)$entry['balance']===9980 && $entry['reason']==='pet_purchase' && $entry['item_id']==='pet:fish_meal','Purchase recorded in shared account ledger');
check(callPet('b','state')['account_wallet']['coins']===0 && !isset(callPet('b','state')['inventory']->fish_meal),'Wallet and inventory account isolation');
denied(fn()=>pets_request($db,'a',array_replace($buy,['item'=>'wool_ball']),$now),409);
pets_query($db,'DELETE FROM pet_operations WHERE user_id=? AND operation_id=?',['a',$buy['operation_id']]);
$retry=pets_request($db,'a',$buy,$now);
check($retry['account_wallet']['coins']===9980 && $retry['inventory']->fish_meal===1,'Wallet ledger prevents charging old retries after operation cleanup');
$db->exec("CREATE TRIGGER fail_pet_inventory BEFORE INSERT ON pet_inventory WHEN NEW.item_id='wool_ball' BEGIN SELECT RAISE(ABORT,'inventory unavailable'); END");
try { callPet('a','buy',['item'=>'wool_ball']); throw new RuntimeException('Expected inventory failure'); } catch (PDOException $e) {}
$db->exec('DROP TRIGGER fail_pet_inventory');
check(callPet('a','state')['account_wallet']['coins']===9980 && (int)pets_query($db,'SELECT COUNT(*) FROM aquarium_wallet_entries')->fetchColumn()===1,'Inventory failure rolls back debit and ledger');
$feed=['action'=>'feed','operation_id'=>str_repeat('3',32)];
$fed=pets_request($db,'a',$feed,$now);$fedAgain=pets_request($db,'a',$feed,$now);
check($fed['me']['care']['experience']===$before['me']['care']['experience']+10 && json_encode($fedAgain['me']['care'])===json_encode($fed['me']['care']),'Feed grants experience only once');
check(!isset($fed['inventory']->fish_meal),'Feed consumes meal');
denied(fn()=>callPet('a','feed'),409);
callPet('a','buy',['item'=>'wool_ball']);denied(fn()=>callPet('a','buy',['item'=>'wool_ball']),409);
$play=callPet('a','play');denied(fn()=>callPet('a','play'),409);
check($play['inventory']->wool_ball===1,'Toy is not consumed');
check(!in_array('bell_badge',array_column(callPet('a','state')['shop'],'id'),true),'Retired bell badge is absent from shop');
$beforeRetired=callPet('a','state')['account_wallet']['coins'];
denied(fn()=>callPet('a','buy',['item'=>'bell_badge']),404);
check(callPet('a','state')['account_wallet']['coins']===$beforeRetired && pet_quantity($db,'a','bell_badge')===0,'Retired item cannot debit wallet or grant inventory');
pets_query($db,'INSERT INTO pet_inventory VALUES(?,?,1)',['a','bell_badge']);
callPet('a','equip',['slot'=>'badge','item'=>'bell_badge']);
check(callPet('a','state')['me']['care']['badge']==='bell_badge','Owned decoration equips');
denied(fn()=>callPet('b','equip',['slot'=>'badge','item'=>'bell_badge']),409);
denied(fn()=>callPet('a','equip',['slot'=>'coins','item'=>'']),400);
denied(fn()=>callPet('a','equip',['slot'=>[],'item'=>'']),400);
callPet('a','equip',['slot'=>'badge','item'=>'']);check(callPet('a','state')['me']['care']['badge']==='','Decoration unequips');
callPet('a','buy',['item'=>'star_glow']);callPet('a','equip',['slot'=>'effect','item'=>'star_glow']);
check(callPet('a','state')['me']['care']['effect']==='star_glow','Effect equips separately');
pets_query($db,'UPDATE pet_care SET experience=49,hunger=99 WHERE user_id=?',['a']);
callPet('a','buy',['item'=>'fish_meal']);$level=callPet('a','feed');check($level['me']['care']['level']===2 && $level['me']['care']['hunger']===100,'Level increases and hunger caps');
check($level['inventory']->celebrate===1,'Level two unlocks celebration automatically');
$rewardCount=(int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='a' AND kind='reward_2'")->fetchColumn();
callPet('a','state');check((int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='a' AND kind='reward_2'")->fetchColumn()===$rewardCount && $rewardCount===1,'Level reward granted once');
$emote=['action'=>'celebrate','operation_id'=>str_repeat('4',32)];pets_request($db,'a',$emote,$now);pets_request($db,'a',$emote,$now);
check((int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='a' AND kind='celebrate'")->fetchColumn()===1,'Celebration retry is idempotent');
denied(fn()=>callPet('a','celebrate'),429);
denied(fn()=>callPet('b','celebrate'),409);
denied(fn()=>callPet('b','equip',['slot'=>'badge','item'=>'companion_title']),409);
callPet('a','buy',['item'=>'fish_meal']);denied(fn()=>callPet('a','feed'),409);
$now+=7200;$later=callPet('a','state');check($later['me']['care']['hunger']===90,'Offline hunger decay');
$same=callPet('a','state');check(json_encode($same['me']['care'])===json_encode($later['me']['care']),'Repeated polling does not accelerate decay');
check(count($later['events'])>0,'History persists beyond 30 seconds');
pets_query($db,"UPDATE pet_care SET experience=99,hunger=20 WHERE user_id='a'");
$three=callPet('a','feed');check($three['me']['care']['level']===3 && $three['inventory']->companion_title===1,'Level three grants title');
callPet('a','equip',['slot'=>'badge','item'=>'companion_title']);
check(callPet('a','state')['me']['care']['badge']==='companion_title','Unlocked title equips');
pets_query($db,"UPDATE pet_care SET experience=199,hunger=20 WHERE user_id='a'");
callPet('a','buy',['item'=>'fish_meal']);$five=callPet('a','feed');check($five['me']['care']['level']===5 && $five['inventory']->heart_glow===1,'Level five grants hearts');
callPet('a','equip',['slot'=>'effect','item'=>'heart_glow']);
check(callPet('a','state')['me']['care']['effect']==='heart_glow','Unlocked effect equips');
check(!isset(callPet('b','state')['inventory']->heart_glow),'Rewards isolated between accounts');
denied(fn()=>callPet('b','equip',['slot'=>'effect','item'=>'heart_glow']),409);
pets_query($db,"UPDATE pet_care SET experience=250 WHERE user_id='b'");
$backfill=callPet('b','state');check($backfill['inventory']->celebrate===1 && $backfill['inventory']->companion_title===1 && $backfill['inventory']->heart_glow===1,'Existing levels receive all missed rewards');
callPet('a','celebrate');
pets_query($db,'UPDATE pet_profiles SET coins=100 WHERE user_id=?',['b']);
denied(fn()=>callPet('b','buy',['item'=>'fish_meal']),409);
check(callPet('b','state')['me']['coins']===100 && !isset(callPet('b','state')['inventory']->fish_meal),'Fish cannot substitute for insufficient account coins');
$before=callPet('a','state');
pets_query($db,'INSERT INTO pet_inventory VALUES(?,?,99)',['b','fish_meal']);
pets_query($db,'UPDATE aquarium_profiles SET coins=20 WHERE user_id=?',['b']);
denied(fn()=>callPet('b','buy',['item'=>'fish_meal']),409);
check(callPet('b','state')['account_wallet']['coins']===20,'Inventory cap does not charge coins');
pets_query($db,'DELETE FROM pet_inventory WHERE user_id=? AND item_id=?',['b','fish_meal']);
$exact=callPet('b','buy',['item'=>'fish_meal']);
check($exact['account_wallet']['coins']===0 && $exact['inventory']->fish_meal===1,'Exact balance purchases successfully');
check(callPet('a','state')['account_wallet']===$before['account_wallet'],'Other account purchase does not change wallet');
denied(fn()=>callPet('a','buy',['item'=>'invalid']),404);
foreach (['host','v1','v2','v3','v4','v5','v6','other'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);
    callPet($id,'state');
}
$visitIds=[];
foreach (['v1','v2','v3','v4','v5'] as $index=>$visitor) {
    $multi=callPet($visitor,'visit',['target'=>'host']);
    $visitIds[$visitor]=$multi['sessions'][0]['id'];
    check(count(callPet('host','state')['sessions'])===$index+1,'Host receives each additional visitor');
}
check(callPet('host','state')['visit_capacity']===5,'Snapshot advertises five visitor capacity');
$hostState=callPet('host','state');
// Every home participant receives current equipment, independently of profile revision.
pets_query($db,'INSERT INTO pet_inventory VALUES(?,?,1)',['host','star_glow']);
callPet('host','equip',['slot'=>'effect','item'=>'star_glow']);
pets_query($db,'UPDATE pet_care SET experience=250 WHERE user_id=?',['v1']);
callPet('v1','state');
callPet('v1','equip',['slot'=>'badge','item'=>'companion_title']);
callPet('v1','equip',['slot'=>'effect','item'=>'heart_glow']);
$equipped=callPet('host','state');
$profilesById=array_column($equipped['visit_roster'],null,'user_id');
check($profilesById['host']['care']['effect']==='star_glow' && $profilesById['v1']['care']['effect']==='heart_glow','Home roster keeps host and visitor effects independent');
check($profilesById['v1']['care']['badge']==='companion_title','Home roster includes visitor title');
$v1Session=array_values(array_filter($equipped['sessions'],fn($s)=>$s['sender']==='v1'))[0];
check($v1Session['other']['care']['effect']==='heart_glow','Session profile includes equipped visitor effect');
check(json_encode(callPet('v1','state')['me']['care'])===json_encode($profilesById['v1']['care']),'Receiving desktop sees the same equipment as its visiting owner');
pets_query($db,'INSERT INTO pet_inventory VALUES(?,?,1)',['v1','star_glow']);
callPet('v1','equip',['slot'=>'effect','item'=>'star_glow']);
$changedById=array_column(callPet('host','state')['visit_roster'],null,'user_id');
check($changedById['v1']['care']['effect']==='star_glow' && $changedById['v1']['revision']===$profilesById['v1']['revision'],'Equipment changes during visits without an outfit revision');
callPet('v1','equip',['slot'=>'effect','item'=>'']);
callPet('v1','equip',['slot'=>'badge','item'=>'']);
$removedById=array_column(callPet('host','state')['visit_roster'],null,'user_id');
check($removedById['v1']['care']['effect']==='' && $removedById['v1']['care']['badge']==='','Receiving desktop sees removal during an active visit');
check($removedById['host']['care']['effect']==='star_glow' && $removedById['v2']['care']['effect']==='','Visitor equipment never changes host or other visitor equipment');
check($hostState['me']['incoming_visitors']===5 && !$hostState['me']['visiting'],'Host snapshot shows incoming visitor count');
$visitorState=callPet('v1','state');
check($visitorState['me']['incoming_visitors']===0 && $visitorState['me']['visiting'],'Visitor snapshot shows away state');
$hostDirectory=array_values(array_filter($visitorState['directory'],fn($p)=>$p['user_id']==='host'))[0];
check($hostDirectory['incoming_visitors']===5 && !$hostDirectory['visiting'],'Directory reports host capacity');
$awayDirectory=array_values(array_filter($hostState['directory'],fn($p)=>$p['user_id']==='v1'))[0];
check($awayDirectory['visiting'] && $awayDirectory['incoming_visitors']===0,'Directory reports away cats');
denied(fn()=>callPet('v6','visit',['target'=>'host']),409);
denied(fn()=>callPet('v1','visit',['target'=>'host']),409);
denied(fn()=>callPet('v1','visit',['target'=>'other']),409);
denied(fn()=>callPet('host','visit',['target'=>'other']),409);
denied(fn()=>callPet('v6','visit',['target'=>'v1']),409);
check(count(callPet('host','state')['sessions'])===5,'Rejected joins preserve all active visits');
callPet('host','wave',['target'=>'v2']);
check(count(callPet('host','state')['sessions'])===5,'Host can wave while hosting several visitors');
$parallelFocus=callPet('v1','focus',['target'=>'host']);
denied(fn()=>callPet('v2','focus',['target'=>'host']),409);
$focusSessions=array_values(array_filter($parallelFocus['sessions'],fn($s)=>$s['kind']==='focus'));
callPet('host','session_end',['session'=>$focusSessions[0]['id']]);
check(count(callPet('host','state')['sessions'])===5,'Focus remains pair-exclusive and independent of visits');
denied(fn()=>callPet('v6','session_end',['session'=>$visitIds['v2']]),403);
callPet('v1','session_end',['session'=>$visitIds['v1']]);
check(count(callPet('host','state')['sessions'])===4,'A departing visitor leaves others active');
$join=['action'=>'visit','operation_id'=>str_repeat('7',32),'target'=>'host'];
$joined=pets_request($db,'v6',$join,$now);
$retry=pets_request($db,'v6',$join,$now);
check($joined['sessions'][0]['id']===$retry['sessions'][0]['id'] && count(callPet('host','state')['sessions'])===5,'A freed slot accepts one idempotent join');
pets_query($db,'UPDATE pet_sessions SET expires_at=? WHERE id=?',[$now,$visitIds['v2']]);
$remaining=callPet('host','state')['sessions'];
check(count($remaining)===4 && !in_array($visitIds['v2'],array_column($remaining,'id'),true),'One expired visit does not end the group');
$legacy=auth_random_id();
pets_query($db,'INSERT INTO pet_sessions(id,kind,sender,recipient,status,expires_at,duration_seconds,started_at) VALUES(?,?,?,?,?,?,?,?)',[$legacy,'visit','v2','host','invited',$now+30,600,0]);
callPet('host','session_accept',['session'=>$legacy]);
check(count(callPet('host','state')['sessions'])===5,'Legacy acceptance can join an existing group');
$overflow=auth_random_id();
pets_query($db,'INSERT INTO pet_sessions(id,kind,sender,recipient,status,expires_at,duration_seconds,started_at) VALUES(?,?,?,?,?,?,?,?)',[$overflow,'visit','v1','host','invited',$now+30,600,0]);
denied(fn()=>callPet('host','session_accept',['session'=>$overflow]),409);
check(pets_query($db,'SELECT status FROM pet_sessions WHERE id=?',[$overflow])->fetchColumn()==='invited','Rejected legacy acceptance preserves invitation');
callPet('host','session_end',['session'=>$overflow]);
foreach (callPet('host','state')['sessions'] as $active) callPet('host','session_end',['session'=>$active['id']]);
check(count(callPet('host','state')['sessions'])===0,'Host can end visitors individually until empty');
check(callPet('host','state')['me']['incoming_visitors']===0 && !callPet('v1','state')['me']['visiting'],'Departure clears capacity and away status');
foreach (['fish','fish_other'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);
    callPet($id,'state');
    pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,1,100) ',[$id]);
    pets_query($db,'INSERT INTO pet_inventory VALUES(?,?,2)',[$id,'fish_meal']);
}
$fishBefore=callPet('fish','state');
check($fishBefore['capabilities']['feed_fish']===true,'Snapshot advertises dried fish feeding');
$fishCommand=['action'=>'feed_fish','operation_id'=>str_repeat('8',32)];
$fishFed=pets_request($db,'fish',$fishCommand,$now);
$fishRetry=pets_request($db,'fish',$fishCommand,$now);
check($fishFed['me']['coins']===19 && $fishRetry['me']['coins']===19,'Fish feeding consumes one fish once');
check($fishFed['me']['care']['hunger']===70 && $fishFed['me']['care']['mood']===72 && $fishFed['me']['care']['experience']===5,'Fish feeding grants care and experience');
check(json_encode($fishFed['me']['care'])===json_encode($fishRetry['me']['care']),'Fish retry grants no additional care');
check($fishFed['inventory']->fish_meal===2 && $fishFed['account_wallet']===$fishBefore['account_wallet'],'Fish feeding preserves purchased food and account gold');
check((int)pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='fish' AND kind='feed_fish'")->fetchColumn()===1,'Fish feeding produces one dedicated event');
check(callPet('fish_other','state')['me']['coins']===20 && json_encode(callPet('fish_other','state')['me']['care'])===json_encode($fishBefore['me']['care']),'Fish feeding is isolated between accounts');
denied(fn()=>pets_request($db,'fish',array_replace($fishCommand,['action'=>'feed']),$now),409);
check(callPet('fish','state')['inventory']->fish_meal===2,'Reused operation cannot consume meal');
$otherFish=pets_request($db,'fish_other',$fishCommand,$now);
check($otherFish['me']['coins']===19 && $otherFish['me']['care']['experience']===5,'Operation ids are scoped to each account');
pets_query($db,"UPDATE pet_care SET hunger=99,mood=99,experience=49 WHERE user_id='fish'");
$fishLevel=callPet('fish','feed_fish');
check($fishLevel['me']['care']['hunger']===100 && $fishLevel['me']['care']['mood']===100 && $fishLevel['me']['care']['experience']===54,'Fish feeding caps care values');
check($fishLevel['me']['care']['level']===2 && $fishLevel['inventory']->celebrate===1,'Fish experience unlocks level rewards');
$fullFish=callPet('fish','state');
denied(fn()=>callPet('fish','feed_fish'),409);
check(json_encode(callPet('fish','state')['me'])===json_encode($fullFish['me']),'Full cat consumes no fish or experience');
pets_query($db,"UPDATE pet_care SET hunger=20 WHERE user_id='fish'");
pets_query($db,"UPDATE pet_profiles SET coins=0 WHERE user_id='fish'");
$noFish=callPet('fish','state');
denied(fn()=>callPet('fish','feed_fish'),409);
check(json_encode(callPet('fish','state')['me'])===json_encode($noFish['me']) && callPet('fish','state')['inventory']->fish_meal===2,'No fish leaves care and purchased food unchanged');
$mealFed=callPet('fish','feed');
check($mealFed['me']['coins']===0 && $mealFed['inventory']->fish_meal===1 && $mealFed['me']['care']['experience']===$noFish['me']['care']['experience']+10,'Meal feeding still works without fish');
pets_query($db,"UPDATE pet_profiles SET coins=1 WHERE user_id='fish'");
$rollbackBefore=callPet('fish','state');
$rollbackCommand=['action'=>'feed_fish','operation_id'=>str_repeat('9',32)];
$db->exec("CREATE TRIGGER fail_fish_event BEFORE INSERT ON pet_events WHEN NEW.kind='feed_fish' BEGIN SELECT RAISE(ABORT,'event unavailable'); END");
try { pets_request($db,'fish',$rollbackCommand,$now); throw new RuntimeException('Expected fish event failure'); } catch (PDOException $e) {}
$db->exec('DROP TRIGGER fail_fish_event');
$rolledBack=callPet('fish','state');
check(json_encode($rolledBack['me'])===json_encode($rollbackBefore['me']) && $rolledBack['inventory']==$rollbackBefore['inventory'],'Event failure rolls back fish debit and growth');
check((int)pets_query($db,'SELECT COUNT(*) FROM pet_operations WHERE user_id=? AND operation_id=?',['fish',$rollbackCommand['operation_id']])->fetchColumn()===0,'Failed feeding does not save operation');
$lastFish=pets_request($db,'fish',$rollbackCommand,$now);
check($lastFish['me']['coins']===0 && $lastFish['me']['care']['experience']===$rollbackBefore['me']['care']['experience']+5,'Failed operation retries successfully and spends exact fish balance');
check(json_encode(pets_request($db,'fish',$rollbackCommand,$now)['me'])===json_encode($lastFish['me']),'Successful exact balance retry is idempotent');
check((int)pets_query($db,"SELECT COUNT(*) FROM aquarium_wallet_entries WHERE user_id IN ('fish','fish_other')")->fetchColumn()===0,'Fish feeding never writes account gold ledger');

// Visit activity is anonymous, short lived and scoped to the current home.
foreach (['acthost','actguest1','actguest2','actstranger','acthome2'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]); callPet($id,'state');
}
$signal=['epoch'=>str_repeat('a',32),'seq'=>1,'typing'=>4,'mouse'=>2];
$outside=callPet('actstranger','state',['activity'=>$signal]);
check($outside['visit_roster']===[] && $outside['input_activity']===[],'No visit exposes no input or roster');
check((int)pets_query($db,'SELECT COUNT(*) FROM pet_input_activity WHERE user_id=?',['actstranger'])->fetchColumn()===0,'Outside visit signals are discarded');
$av1=callPet('actguest1','visit',['target'=>'acthost']);
$av2=callPet('actguest2','visit',['target'=>'acthost']);
$wire=api_decode_body(json_encode(['action'=>'state','activity'=>$signal],JSON_THROW_ON_ERROR));
$hostSignal=pets_request($db,'acthost',$wire,$now);
check($hostSignal['capabilities']['visit_input']===true,'Snapshot advertises anonymous visit input');
check(array_column($hostSignal['visit_roster'],'user_id')===['acthost','actguest1','actguest2'],'Host sees complete stable roster');
$guestSignal=callPet('actguest1','state',['activity'=>array_replace($signal,['typing'=>2])]);
check(array_column($guestSignal['visit_roster'],'user_id')===['acthost','actguest1','actguest2'],'Outgoing visitor sees host and fellow visitor');
check(count($guestSignal['input_activity'])===2 && $guestSignal['input_activity'][0]['typing']===4,'Visitor receives owner and peer signals');
check(array_keys($guestSignal['input_activity'][0])===['user_id','epoch','seq','typing','mouse','updated_at'],'Input contains counts without keys or pointer data');
check(callPet('actstranger','state')['input_activity']===[],'Directory browser never receives visit input');
$beforeSignals=(int)pets_query($db,'SELECT COUNT(*) FROM pet_events')->fetchColumn();
$repeated=callPet('acthost','state',['activity'=>$signal],$now+2);
check($repeated['input_activity'][0]['updated_at']===$now,'Repeated sequence does not refresh input');
$older=callPet('acthost','state',['activity'=>array_replace($signal,['seq'=>0])],$now+3);
check($older['input_activity'][0]['seq']===1,'Out of order sequence is ignored');
$newer=callPet('acthost','state',['activity'=>array_replace($signal,['seq'=>2,'typing'=>8,'mouse'=>4])],$now+3);
check($newer['input_activity'][0]['seq']===2 && $newer['input_activity'][0]['typing']===8,'New input sequence replaces prior sample');
check((int)pets_query($db,'SELECT COUNT(*) FROM pet_events')->fetchColumn()===$beforeSignals,'Input does not flood persistent interaction events');
foreach ([['typing'=>9],['typing'=>-1],['typing'=>'1'],['mouse'=>5],['seq'=>-1],['seq'=>1.5],['epoch'=>'invalid'],['code'=>'KeyA'],['text'=>'secret'],['x'=>0.5]] as $invalid)
    denied(fn()=>callPet('acthost','state',['activity'=>array_replace($signal,$invalid)]),400);
$malformed=$signal; unset($malformed['typing']); denied(fn()=>callPet('acthost','state',['activity'=>$malformed]),400);
check(callPet('actguest2','state',[],$now+9)['input_activity']===[],'Signals expire after five seconds');
$now+=10;
callPet('acthost','state');
callPet('actguest1','session_end',['session'=>$av1['sessions'][0]['id']]);
check(callPet('actguest1','state')['visit_roster']===[] && callPet('actguest1','state')['input_activity']===[],'Departed guest immediately loses roster and input');
callPet('acthome2','state');
callPet('actguest1','visit',['target'=>'acthome2']);
$otherHome=callPet('actguest1','state');
check(array_column($otherHome['visit_roster'],'user_id')===['acthome2','actguest1'] && $otherHome['input_activity']===[],'Another home does not inherit old activity');
callPet('acthost','state',['activity'=>array_replace($signal,['epoch'=>str_repeat('b',32),'seq'=>1])]);
check(callPet('actguest2','state')['input_activity'][0]['epoch']===str_repeat('b',32),'Fresh process epoch can restart sequence');
check(callPet('actguest1','state')['input_activity']===[],'Current signal stays isolated from another home');
$afterExpiry=callPet('actguest2','state',[],$now+601);
check($afterExpiry['visit_roster']===[] && $afterExpiry['input_activity']===[],'Expired visits expose no participant data');

// Versioned appearance roundtrip and old-client protection.
$cat=['id'=>'my-kuro','name'=>'灏忓ⅷ','fur'=>'#141314','patch'=>'#ffffff','accent'=>'#885533','eye'=>'#88cc33','eye2'=>'#55ccdd','pattern'=>'bicolor','spots'=>[],
    'kuro'=>['version'=>1,'preset'=>'black','furColor'=>'#553388','headWidth'=>1.12,'headphones'=>true]];
$revision=callPet('a','state')['me']['revision'];
$profile=['action'=>'profile','operation_id'=>str_repeat('e',32),'revision'=>$revision,'appearance_version'=>1,'outfit'=>['coat'=>'my-kuro','cats'=>[$cat]]];
$roundtrip=pets_request($db,'a',$profile,$now);
check($roundtrip['capabilities']['kuro_appearance_v1']===true,'Appearance capability');
check($roundtrip['me']['outfit']['cats'][0]['kuro']===$cat['kuro'],'Kuro extension persists');
check(pets_request($db,'a',$profile,$now)['me']['revision']===$revision+1,'Appearance duplicate is idempotent');
$oldCat=$cat;unset($oldCat['kuro']);
$legacy=callPet('a','profile',['revision'=>$revision+1,'outfit'=>['coat'=>'my-kuro','cats'=>[$oldCat]]]);
check($legacy['me']['outfit']['cats'][0]['kuro']===$cat['kuro'],'Old client cannot strip existing extension');
foreach ([['version'=>2],['furColor'=>'red'],['headWidth'=>9],['headWidth'=>'1.1'],['headphones'=>1],['pattern'=>'bad'],['secret'=>'bad']] as $invalid) {
    $bad=$cat;$bad['kuro']=array_replace($cat['kuro'],$invalid);
    denied(fn()=>pets_outfit(['coat'=>'my-kuro','cats'=>[$bad]]),400);
}
check(!isset(callPet('b','state')['me']['outfit']['cats'][0]['kuro']),'Other account does not inherit appearance');

// Both desktops must receive the selected versioned skin, including edits made during a visit.
foreach (['skinhost','skinguest'] as $id) pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);
$hostCat=$cat; $hostCat['kuro']['furColor']='#663399';
$guestCat=$cat; $guestCat['kuro']['furColor']='#2266cc';
$guestCat['kuro']+=['character'=>'naiwa','eyeCatchlightStyle'=>'star','tailStyle'=>'plume'];
callPet('skinhost','profile',['revision'=>0,'appearance_version'=>1,'outfit'=>['coat'=>'my-kuro','cats'=>[$hostCat]]]);
callPet('skinguest','profile',['revision'=>0,'appearance_version'=>2,'outfit'=>['coat'=>'my-kuro','cats'=>[$guestCat]]]);
callPet('skinguest','visit',['target'=>'skinhost']);
$home=callPet('skinhost','state');
check($home['visit_roster'][0]['outfit']['cats'][0]['kuro']===$hostCat['kuro'],'Receiving visitor preserves the home skin');
check($home['visit_roster'][1]['outfit']['cats'][0]['kuro']===$guestCat['kuro'],'Host receives the visitor selected skin');
check(json_encode(callPet('skinguest','state')['visit_roster'])===json_encode($home['visit_roster']),'Both accounts see identical versioned appearances');
$guestCat['kuro']['furColor']='#cc3355';
$guestOldClient=$guestCat;
foreach (['character','eyeCatchlightStyle','tailStyle'] as $key) unset($guestOldClient['kuro'][$key]);
callPet('skinguest','profile',['revision'=>1,'appearance_version'=>1,'outfit'=>['coat'=>'my-kuro','cats'=>[$guestOldClient]]]);
$home=callPet('skinhost','state');
check($home['visit_roster'][1]['outfit']['cats'][0]['kuro']===$guestCat['kuro'],'Visitor skin updates propagate during an active visit');
check($home['visit_roster'][0]['outfit']['cats'][0]['kuro']===$hostCat['kuro'],'Visitor update cannot overwrite home appearance');
callPet('skinguest','state',['activity'=>['epoch'=>str_repeat('c',32),'seq'=>1,'typing'=>4,'mouse'=>0]]);
$home=callPet('skinhost','state');
check($home['input_activity'][0]['user_id']==='skinguest' && $home['input_activity'][0]['typing']===4,'Away visitor typing reaches the receiving desktop');

$guestReset=callPet('skinguest','profile',['revision'=>2,'appearance_version'=>2,'outfit'=>['coat'=>'my-kuro','cats'=>[$guestOldClient]]]);
check($guestReset['me']['outfit']['cats'][0]['kuro']===$guestOldClient['kuro'],'New client can reset new appearance options');
check($guestReset['capabilities']['kuro_appearance_521']===true,'New appearance capability');

$plazaCat=$guestOldClient;
$plazaCat['plaza']=['accessories'=>['headTop'=>'beret','face'=>'round-glasses','neck'=>null],
    'fur'=>['tailFluffy'=>true,'tailColor'=>'#4488cc']];
$plazaOutfit=['coat'=>'my-kuro','cats'=>[$plazaCat]];
$body=api_decode_body(json_encode(['action'=>'profile','operation_id'=>bin2hex(random_bytes(16)),
    'revision'=>3,'appearance_version'=>3,'outfit'=>$plazaOutfit]),65536);
pets_request($db,'skinguest',$body,$now);
$home=callPet('skinhost','state');
check($home['visit_roster'][1]['outfit']['cats'][0]['plaza']===$plazaCat['plaza'],'Plaza details arrive in the guest profile');
check(!isset($home['visit_roster'][0]['outfit']['cats'][0]['plaza']),'Guest import is isolated from home appearance');
$older=callPet('skinguest','profile',['revision'=>4,'appearance_version'=>2,'outfit'=>['coat'=>'my-kuro','cats'=>[$guestOldClient]]]);
check($older['me']['outfit']['cats'][0]['plaza']===$plazaCat['plaza'],'Older client cannot strip Plaza details');
$reset=callPet('skinguest','profile',['revision'=>5,'appearance_version'=>3,'outfit'=>['coat'=>'my-kuro','cats'=>[$guestOldClient]]]);
check(!isset($reset['me']['outfit']['cats'][0]['plaza']),'Current client can remove Plaza details');

$plazaCat['plaza']['customParts3D']=['body'=>['part'=>'body','croppedDataUrl'=>'data:image/png;base64,iVBORw0KGgo=']];
$plazaOutfit['cats']=[$plazaCat];
$new=callPet('skinguest','profile',['revision'=>6,'appearance_version'=>4,'outfit'=>$plazaOutfit]);
check($new['capabilities']['kuro_plaza_parts']===true,'Custom Plaza parts are advertised');
check(callPet('skinhost','state')['visit_roster'][1]['outfit']['cats'][0]['plaza']['customParts3D']===$plazaCat['plaza']['customParts3D'],
    'The visit delivers the author’s clothing texture');
$withoutParts=$plazaCat; unset($withoutParts['plaza']['customParts3D']);
$legacyParts=callPet('skinguest','profile',['revision'=>7,'appearance_version'=>3,'outfit'=>['coat'=>'my-kuro','cats'=>[$withoutParts]]]);
check($legacyParts['me']['outfit']['cats'][0]['plaza']['customParts3D']===$plazaCat['plaza']['customParts3D'],
    'Older Plaza client preserves custom textures on save');

$plushCat=$plazaCat;
$plushCat['kuro']['plushFur']=true;
$plush=callPet('skinguest','profile',['revision'=>8,'appearance_version'=>5,'outfit'=>['coat'=>'my-kuro','cats'=>[$plushCat]]]);
check($plush['capabilities']['kuro_plush_fur']===true,'Plush fur is advertised');
check(callPet('skinhost','state')['visit_roster'][1]['outfit']['cats'][0]['kuro']['plushFur']===true,'Visit roster carries plush fur');
$legacyPlush=callPet('skinguest','profile',['revision'=>9,'appearance_version'=>4,'outfit'=>$plazaOutfit]);
check($legacyPlush['me']['outfit']['cats'][0]['kuro']['plushFur']===true,'Older client preserves plush fur on save');
$clearedPlush=callPet('skinguest','profile',['revision'=>10,'appearance_version'=>5,'outfit'=>$plazaOutfit]);
check(!isset($clearedPlush['me']['outfit']['cats'][0]['kuro']['plushFur']),'Current client can disable plush fur');

$plushConfig=['plushFurAmount'=>0.72,'plushFurRadius'=>0.075,'plushFurSilver'=>0.85,'plushFurGhost'=>0,'plushFurBelly'=>0.65,'plushFurToeColor'=>'#967388'];
$officialFurCat=$plazaCat;
$officialFurCat['kuro']=array_replace($officialFurCat['kuro'],$plushConfig);
$officialFurOutfit=['coat'=>'my-kuro','cats'=>[$officialFurCat]];
$officialFur=callPet('skinguest','profile',['revision'=>11,'appearance_version'=>6,'outfit'=>$officialFurOutfit]);
check($officialFur['capabilities']['kuro_plush_fur_config']===true,'Official plush fur configuration is advertised');
check(array_intersect_key($officialFur['me']['outfit']['cats'][0]['kuro'],$plushConfig)===$plushConfig,'Official plush fur parameters round trip');
check(array_intersect_key(callPet('skinhost','state')['visit_roster'][1]['outfit']['cats'][0]['kuro'],$plushConfig)===$plushConfig,'Visit roster carries the official plush fur parameters');
$revision=12;
foreach ([5,4,3,2,1,0] as $legacyVersion) {
    $legacyOutfit=$plazaOutfit;
    $legacyOutfit['cats'][0]['kuro']['plushFurAmount']=0.1;
    $legacy=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>$legacyVersion,'outfit'=>$legacyOutfit]);
    check(array_intersect_key($legacy['me']['outfit']['cats'][0]['kuro'],$plushConfig)===$plushConfig,'Older client preserves official plush fur parameters');
}
foreach (['plushFurAmount'=>1.01,'plushFurRadius'=>0.076,'plushFurSilver'=>-0.01,'plushFurGhost'=>'0.5','plushFurBelly'=>true,'plushFurToeColor'=>'red'] as $key=>$value) {
    $invalid=$officialFurOutfit;
    $invalid['cats'][0]['kuro'][$key]=$value;
    denied(fn()=>callPet('skinguest','profile',['revision'=>$revision,'appearance_version'=>6,'outfit'=>$invalid]),400);
}
$clearedOfficialFur=callPet('skinguest','profile',['revision'=>$revision,'appearance_version'=>6,'outfit'=>$plazaOutfit]);
check(array_intersect_key($clearedOfficialFur['me']['outfit']['cats'][0]['kuro'],$plushConfig)===[],'Current client can remove official plush fur parameters');

// The Yuumi contour is the upstream switch for both cheek tufts and the neck ruff.
$revision++;
$yuumiOutfit=$officialFurOutfit;
$yuumiOutfit['cats'][0]['kuro']['faceShape']='yuumi';
$yuumi=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>7,'outfit'=>$yuumiOutfit]);
check($yuumi['capabilities']['kuro_face_yuumi']===true,'Yuumi contour is advertised');
check($yuumi['me']['outfit']['cats'][0]['kuro']['faceShape']==='yuumi','Yuumi contour round trips');
check(callPet('skinhost','state')['visit_roster'][1]['outfit']['cats'][0]['kuro']['faceShape']==='yuumi','Visit roster carries Yuumi contour');
$v6Outfit=$officialFurOutfit;
$v6Outfit['cats'][0]['kuro']['faceShape']='round';
$v6Outfit['cats'][0]['kuro']['plushFurAmount']=0.5;
$v6=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>6,'outfit'=>$v6Outfit]);
check($v6['me']['outfit']['cats'][0]['kuro']['faceShape']==='yuumi','Version six preserves Yuumi geometry');
check($v6['me']['outfit']['cats'][0]['kuro']['plushFurAmount']===0.5,'Version six still edits official plush fur');
foreach ([5,4,3,2,1,0] as $legacyVersion) {
    $legacyOutfit=$plazaOutfit;
    $legacyOutfit['cats'][0]['kuro']['faceShape']='round';
    $legacy=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>$legacyVersion,'outfit'=>$legacyOutfit]);
    check($legacy['me']['outfit']['cats'][0]['kuro']['faceShape']==='yuumi','Legacy client preserves Yuumi geometry');
    check($legacy['me']['outfit']['cats'][0]['kuro']['plushFurAmount']===0.5,'Legacy client preserves official plush fur alongside Yuumi');
}
$resetYuumi=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>7,'outfit'=>$v6Outfit]);
check($resetYuumi['me']['outfit']['cats'][0]['kuro']['faceShape']==='round','Version seven can change Yuumi to another face shape');
$ignoredYuumi=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>6,'outfit'=>$yuumiOutfit]);
check($ignoredYuumi['me']['outfit']['cats'][0]['kuro']['faceShape']==='round','Legacy clients cannot create an unsupported Yuumi contour');

$classified=$yuumiOutfit;
$classified['cats'][0]['plaza']['characterType']='animal';
$classifiedState=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>8,'outfit'=>$classified]);
check($classifiedState['capabilities']['kuro_character_type']===true &&
    $classifiedState['me']['outfit']['cats'][0]['plaza']['characterType']==='animal','Version eight round-trips Plaza character type');
$oldWriter=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>7,'outfit'=>$yuumiOutfit]);
check($oldWriter['me']['outfit']['cats'][0]['plaza']['characterType']==='animal','Version seven preserves the stored character type');
$invalidType=$classified;
$invalidType['cats'][0]['plaza']['characterType']=['animal'];
denied(fn()=>callPet('skinguest','profile',['revision'=>$revision,'appearance_version'=>8,'outfit'=>$invalidType]),400);
$resetType=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>8,'outfit'=>$yuumiOutfit]);
check(!isset($resetType['me']['outfit']['cats'][0]['plaza']['characterType']),'Version eight can remove the character type');

$withAccessory=$classified;
$withAccessory['desktop']=['renderMode'=>'3d','keyboardLayout'=>'87','mouseStyle'=>'critter','leftMouse'=>true];
$withAccessory['cats'][0]['plaza']['customParts3D']=['head'=>['dataUrl'=>'data:image/png;base64,'.base64_encode(str_repeat('x',72000))]];
$spare=$withAccessory['cats'][0]; $spare['id']='spare';
$withAccessory['cats'][]=$spare;
$largeState=callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>9,'outfit'=>$withAccessory]);
check($largeState['capabilities']['outfit_desktop_v1'] && count($largeState['me']['outfit']['cats'])===2,'Extended profile stores the full wardrobe above the legacy TEXT limit');
$guestView=array_column(callPet('skinhost','state')['visit_roster'],null,'user_id')['skinguest'];
check($guestView['outfit']['desktop']===$withAccessory['desktop'] && count($guestView['outfit']['cats'])===1 &&
    $guestView['outfit']['cats'][0]['plaza']===$withAccessory['cats'][0]['plaza'],'Active visit receives equipped accessories and desktop style without the spare outfit');
$renamed=callPet('skinguest','profile',['revision'=>$revision,'appearance_version'=>9,'name'=>'Renamed guest']);
check($renamed['me']['revision']===$revision && $renamed['me']['outfit']===$largeState['me']['outfit'],'Renaming preserves a large saved outfit');
$withAccessory['cats'][0]['plaza']['customParts3D']['head']['dataUrl'].='abcd';
$withAccessory['desktop']['keyboardLayout']='104';
callPet('skinguest','profile',['revision'=>$revision++,'appearance_version'=>9,'outfit'=>$withAccessory]);
$liveGuest=array_column(callPet('skinhost','state')['visit_roster'],null,'user_id')['skinguest'];
check($liveGuest['outfit']['desktop']['keyboardLayout']==='104' &&
    $liveGuest['outfit']['cats'][0]['plaza']===$withAccessory['cats'][0]['plaza'],'A guest can update their look during an active visit');

// PixelFX purchases, independent equipment and live visit snapshots.
foreach (['fxhost','fxguest'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]); callPet($id,'state');
    pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,1,10000)',[$id]);
}
$fxShop=array_column(callPet('fxguest','state')['shop'],null,'id');
check($fxShop['hit_spark']['kind']==='impact' && $fxShop['fireflies']['kind']==='effect','New products use separate impact and ambient slots');
$effectPrices=array_column(array_values(array_filter($fxShop,fn($item)=>in_array($item['kind'],['effect','impact'],true))),'price');
check(count($effectPrices)===8 && count(array_filter($effectPrices,fn($price)=>$price===500))===5 && count(array_filter($effectPrices,fn($price)=>$price===1000))===3,'Five critters cost 500; existing ambient and keyboard effects retain their prices');
callPet('fxhost','buy',['item'=>'star_glow']);
check(callPet('fxhost','state')['account_wallet']['coins']===9000 && pet_quantity($db,'fxhost','star_glow')===1,'Star effect purchase debits 1000 gold');
$sparkBuy=['action'=>'buy','operation_id'=>str_repeat('d',32),'item'=>'hit_spark','currency'=>'account_coins'];
pets_request($db,'fxguest',$sparkBuy,$now); pets_request($db,'fxguest',$sparkBuy,$now);
check(callPet('fxguest','state')['account_wallet']['coins']===9000 && pet_quantity($db,'fxguest','hit_spark')===1,'Impact purchase retry debits 1000 gold and grants once');
denied(fn()=>callPet('fxguest','buy',['item'=>'hit_spark']),409);
callPet('fxguest','buy',['item'=>'fireflies']);
check(callPet('fxguest','state')['account_wallet']['coins']===8000,'Buying both effects debits 2000 account gold');
denied(fn()=>callPet('fxhost','equip',['slot'=>'impact','item'=>'hit_spark']),409);
denied(fn()=>callPet('fxhost','equip',['slot'=>'effect','item'=>'fireflies']),409);
denied(fn()=>callPet('fxguest','equip',['slot'=>'effect','item'=>'hit_spark']),400);
denied(fn()=>callPet('fxguest','equip',['slot'=>'impact','item'=>'fireflies']),400);
callPet('fxguest','equip',['slot'=>'impact','item'=>'hit_spark']);
callPet('fxguest','equip',['slot'=>'effect','item'=>'fireflies']);
$fxCare=callPet('fxguest','state')['me']['care'];
check($fxCare['impact']==='hit_spark' && $fxCare['effect']==='fireflies','Impact and fireflies equip simultaneously');
callPet('fxguest','visit',['target'=>'fxhost']);
$fxRoster=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check(json_encode($fxRoster['fxguest']['care'])===json_encode($fxCare) && $fxRoster['fxhost']['care']['impact']==='' && $fxRoster['fxhost']['care']['effect']==='','Visit equipment remains scoped to its visiting owner');
callPet('fxguest','equip',['slot'=>'impact','item'=>'']);
$fxRoster=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check($fxRoster['fxguest']['care']['impact']==='' && $fxRoster['fxguest']['care']['effect']==='fireflies','Removing impact during visit preserves fireflies');
callPet('fxguest','equip',['slot'=>'impact','item'=>'hit_spark']);
callPet('fxguest','equip',['slot'=>'effect','item'=>'']);
$fxRoster=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check($fxRoster['fxguest']['care']['impact']==='hit_spark' && $fxRoster['fxguest']['care']['effect']==='','Removing fireflies during visit preserves impact');
check(pet_quantity($db,'fxguest','fireflies')===1 && pet_quantity($db,'fxguest','hit_spark')===1,'Unequipping never consumes permanent products');

// Stack changes use explicit enabled flags so retries never invert the selection.
$beforeStack=callPet('fxguest','state');
check($beforeStack['me']['care']['effects']===[],'Legacy clear produces empty authoritative effects');
callPet('fxguest','buy',['item'=>'star_glow']);
pets_query($db,"UPDATE pet_care SET experience=200,effect='star_glow',effects_json=NULL WHERE user_id='fxguest'");
check(callPet('fxguest','state')['me']['care']['effects']===['star_glow'],'Unmigrated equipment remains equipped without a data rewrite');
$stackOp=['action'=>'equip','operation_id'=>str_repeat('e',32),'slot'=>'effect','item'=>'fireflies','enabled'=>true];
$stack=pets_request($db,'fxguest',$stackOp,$now);$retry=pets_request($db,'fxguest',$stackOp,$now);
check($stack['me']['care']['effects']===['star_glow','fireflies'] && $retry['me']['care']['effects']===$stack['me']['care']['effects'],'Stack addition and retry preserve previous effect exactly once');
callPet('fxguest','equip',['slot'=>'effect','item'=>'heart_glow','enabled'=>true]);
$all=callPet('fxguest','state')['me']['care'];
check($all['effects']===['star_glow','fireflies','heart_glow'] && $all['impact']==='hit_spark','All ambient effects and impact can coexist');
$view=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check(json_encode($view['fxguest']['care'])===json_encode($all) && $view['fxhost']['care']['effects']===[],'Stacked effects reach host without changing its equipment');
callPet('fxguest','equip',['slot'=>'effect','item'=>'fireflies','enabled'=>false]);
$removed=callPet('fxguest','state')['me']['care'];
check($removed['effects']===['star_glow','heart_glow'] && $removed['impact']==='hit_spark','Removing one ambient effect preserves every other effect');
callPet('fxguest','equip',['slot'=>'effect','item'=>'fireflies','enabled'=>false]);
check(callPet('fxguest','state')['me']['care']['effects']===$removed['effects'],'Repeated disable never re-enables or removes another effect');
callPet('fxguest','equip',['slot'=>'effect','item'=>'star_glow','enabled'=>true]);
check(count(callPet('fxguest','state')['me']['care']['effects'])===2,'Enabling an already equipped effect never duplicates it');
denied(fn()=>callPet('fxhost','equip',['slot'=>'effect','item'=>'fireflies','enabled'=>true]),409);
denied(fn()=>callPet('fxguest','equip',['slot'=>'effect','item'=>'fireflies','enabled'=>'false']),400);
denied(fn()=>callPet('fxguest','equip',['slot'=>'effect','item'=>'','enabled'=>false]),400);
$reloaded=pet_care_view(pets_query($db,"SELECT * FROM pet_care WHERE user_id='fxguest'")->fetch(PDO::FETCH_ASSOC));
check($reloaded['effects']===callPet('fxguest','state')['me']['care']['effects'],'Stacked effects survive reading a fresh database row');
callPet('fxguest','equip',['slot'=>'effect','item'=>'fireflies']);
check(callPet('fxguest','state')['me']['care']['effects']===['fireflies'],'Legacy clients keep their replacement semantics');
callPet('fxguest','equip',['slot'=>'effect','item'=>'']);
check(callPet('fxguest','state')['me']['care']['effects']===[],'Legacy empty selection clears effects without stale fallback');

// Per-item palette validation, persistence, retry, and visitor propagation.
$flyPalette=['#110022','#330044','#660088','#9900bb','#cc66dd','#ffccff'];
$hitPalette=['#001122','#003344','#006688','#0099bb','#66ccee','#aaddff','#ffffff'];
$paletteBefore=callPet('fxguest','state');
check(json_encode($paletteBefore['me']['care']['effect_palettes'])==='{}','Missing palette configuration leaves upstream defaults active');
$paletteCommand=['action'=>'configure_effect','operation_id'=>str_repeat('f',32),'item'=>'fireflies','palette'=>$flyPalette];
$colored=pets_request($db,'fxguest',$paletteCommand,$now);
$colorRetry=pets_request($db,'fxguest',$paletteCommand,$now);
check($colored['me']['care']['effect_palettes']->fireflies===$flyPalette && json_encode($colorRetry['me']['care'])===json_encode($colored['me']['care']),'Palette save and retry preserve exactly the requested colors');
callPet('fxguest','configure_effect',['item'=>'hit_spark','palette'=>$hitPalette]);
$bothPalettes=callPet('fxguest','state')['me']['care']['effect_palettes'];
check($bothPalettes->fireflies===$flyPalette && $bothPalettes->hit_spark===$hitPalette,'Two effect palettes save independently');
$colorHost=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check(json_encode($colorHost['fxguest']['care']['effect_palettes'])===json_encode($bothPalettes) && json_encode($colorHost['fxhost']['care']['effect_palettes'])==='{}','Only visiting owner palette changes propagate to host');
$paletteAfter=callPet('fxguest','state');
check($paletteAfter['me']['care']['effects']===$paletteBefore['me']['care']['effects'] && $paletteAfter['me']['care']['impact']===$paletteBefore['me']['care']['impact'] && $paletteAfter['account_wallet']===$paletteBefore['account_wallet'],'Configuring colors neither equips nor charges coins');
denied(fn()=>callPet('fxhost','configure_effect',['item'=>'fireflies','palette'=>$flyPalette]),409);
denied(fn()=>callPet('fxguest','configure_effect',['item'=>'star_glow','palette'=>$flyPalette]),400);
foreach ([null,'#ffffff',[],['#ffffff'],array_fill(0,7,'#ffffff'),array_fill(0,6,'red'),array_fill(0,6,'#abcd'),array_fill(0,6,123),['x'=>'#ffffff']] as $invalid) {
    if ($invalid===[]) continue;
    denied(fn()=>callPet('fxguest','configure_effect',['item'=>'fireflies','palette'=>$invalid]),400);
}
check(json_encode(callPet('fxguest','state')['me']['care']['effect_palettes'])===json_encode($bothPalettes),'Rejected palette writes leave saved colors unchanged');
callPet('fxguest','configure_effect',['item'=>'fireflies','palette'=>array_map('strtoupper',$flyPalette)]);
check(callPet('fxguest','state')['me']['care']['effect_palettes']->fireflies===$flyPalette,'Palette colors normalize to lowercase');
callPet('fxguest','configure_effect',['item'=>'fireflies','palette'=>[]]);
$reset=callPet('fxguest','state')['me']['care']['effect_palettes'];
check(!isset($reset->fireflies) && $reset->hit_spark===$hitPalette,'Reset removes only the selected palette override');
$persisted=pet_care_view(pets_query($db,"SELECT * FROM pet_care WHERE user_id='fxguest'")->fetch(PDO::FETCH_ASSOC));
check($persisted['effect_palettes']->hit_spark===$hitPalette,'Palette survives loading a fresh stored row');
callPet('fxguest','configure_effect',['item'=>'hit_spark','palette'=>[]]);
check(json_encode(callPet('fxguest','state')['me']['care']['effect_palettes'])==='{}','Resetting both effects restores defaults');

// Five independent companions and a separate cursor slot share the authoritative gold wallet.
foreach (['fxcompanions','fxpoor'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);callPet($id,'state');
    pets_query($db,'INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES(?,1,?)',[$id,$id==='fxpoor'?499:10000]);
}
foreach (['bat','bird','butterfly','jellyfish','slime'] as $item) {
    check($fxShop[$item]['price']===500 && $fxShop[$item]['kind']==='effect','Critter price and stacking slot');
    callPet('fxcompanions','buy',['item'=>$item]);callPet('fxcompanions','equip',['slot'=>'effect','item'=>$item,'enabled'=>true]);
}
$companions=callPet('fxcompanions','state');
check(count($companions['me']['care']['effects'])===5 && $companions['account_wallet']['coins']===7500,'All five critters stack and debit exactly 2500 gold');
denied(fn()=>callPet('fxpoor','buy',['item'=>'bat']),409);
denied(fn()=>callPet('fxpoor','equip',['slot'=>'effect','item'=>'bat','enabled'=>true]),409);
check($fxShop['ground_slam']['price']===1000 && $fxShop['ground_slam']['kind']==='cursor','Mouse product price and independent slot');
$cursorBuy=['action'=>'buy','operation_id'=>str_repeat('7',32),'item'=>'ground_slam','currency'=>'account_coins'];
pets_request($db,'fxcompanions',$cursorBuy,$now);pets_request($db,'fxcompanions',$cursorBuy,$now);
callPet('fxcompanions','buy',['item'=>'hit_spark']);callPet('fxcompanions','equip',['slot'=>'impact','item'=>'hit_spark']);
callPet('fxcompanions','equip',['slot'=>'cursor','item'=>'ground_slam']);
$combined=callPet('fxcompanions','state');
check($combined['me']['care']['cursor']==='ground_slam' && $combined['me']['care']['impact']==='hit_spark' && count($combined['me']['care']['effects'])===5,'Mouse, keyboard and all companions equip independently');
check($combined['account_wallet']['coins']===5500,'Mouse purchase retry charges once');
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','enabled'=>false]);
callPet('fxcompanions','equip',['slot'=>'cursor','item'=>'']);
$cleared=callPet('fxcompanions','state')['me']['care'];
check($cleared['cursor']==='' && $cleared['impact']==='hit_spark' && count($cleared['effects'])===4,'Unequipping a critter or mouse preserves every other product');
denied(fn()=>callPet('fxpoor','equip',['slot'=>'cursor','item'=>'ground_slam']),409);
denied(fn()=>callPet('fxcompanions','equip',['slot'=>'impact','item'=>'ground_slam']),400);
// Repeatable animals retain independent quantities, with the same retry-safe gold ledger.
$repeat=['action'=>'buy','operation_id'=>str_repeat('8',32),'item'=>'bird','currency'=>'account_coins'];
pets_request($db,'fxcompanions',$repeat,$now);pets_request($db,'fxcompanions',$repeat,$now);
$multi=callPet('fxcompanions','state');
check(((array)$multi['inventory'])['bird']===2 && $multi['account_wallet']['coins']===5000,'Repeat animal purchase and retry grant only one more animal for 500');
callPet('fxcompanions','buy',['item'=>'bat']);
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','count'=>2]);
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bat','count'=>2]);
$quantities=callPet('fxcompanions','state')['me']['care'];
check((array)$quantities['effect_counts']==['bat'=>2,'butterfly'=>1,'jellyfish'=>1,'slime'=>1,'bird'=>2],'Per-species quantities coexist and legacy equipment defaults to one');
foreach ([-1,100,1.5,'2',true,null] as $invalid) denied(fn()=>callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','count'=>$invalid]),400);
denied(fn()=>callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','count'=>3]),409);
denied(fn()=>callPet('fxcompanions','equip',['slot'=>'impact','item'=>'hit_spark','count'=>1]),400);
denied(fn()=>callPet('fxcompanions','buy',['item'=>'ground_slam']),409);
check(json_encode(callPet('fxcompanions','state')['me']['care'])===json_encode($quantities),'Invalid counts never change equipped animals');
check(callPet('fxcompanions','state')['account_wallet']['coins']===4500,'Rejected quantity and permanent product actions never charge');
$visit=callPet('fxcompanions','visit',['target'=>'fxhost']);
$roster=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check(json_encode($roster['fxcompanions']['care'])===json_encode($quantities),'Host snapshot includes visitor animal quantities');
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','count'=>0]);
$zero=callPet('fxcompanions','state')['me']['care'];
check(!in_array('bird',$zero['effects'],true) && !isset(((array)$zero['effect_counts'])['bird']) && ((array)$zero['effect_counts'])['bat']===2,'Zero removes only the selected species');
$roster=array_column(callPet('fxhost','state')['visit_roster'],null,'user_id');
check(json_encode($roster['fxcompanions']['care'])===json_encode($zero),'Changing count propagates during visit');
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'bird','enabled'=>true]);
check(((array)callPet('fxcompanions','state')['me']['care']['effect_counts'])['bird']===1,'Legacy enable equips one animal after count zero');
pets_query($db,"UPDATE pet_inventory SET quantity=99 WHERE user_id='fxcompanions' AND item_id='slime'");
denied(fn()=>callPet('fxcompanions','buy',['item'=>'slime']),409);
callPet('fxcompanions','equip',['slot'=>'effect','item'=>'slime','count'=>99]);
check(((array)callPet('fxcompanions','state')['me']['care']['effect_counts'])['slime']===99,'Owned inventory cap is equipable');
check(callPet('fxcompanions','state')['account_wallet']['coins']===4500,'Inventory cap rejects purchase before charging gold');

// Desktop drops use server time, account ownership and an independent per-drop wallet key.
foreach (['dropclock','dropowner','dropother','dropwallet'] as $id) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);callPet($id,'state');
}
$base=$now+100000;
pets_query($db,"UPDATE pet_care SET experience=299 WHERE user_id='dropclock'");
$locked=callPet('dropclock','state',[],$base);
check(!$locked['desktop_pickups']['unlocked'] && !$locked['desktop_pickups']['items'],'Level six never spawns desktop drops');
denied(fn()=>callPet('dropclock','collect_pickup',['pickup'=>str_repeat('e',32)],$base),403);
pets_query($db,"UPDATE pet_care SET experience=300 WHERE user_id IN ('dropclock','dropowner','dropother','dropwallet')");
$unlocked=callPet('dropclock','state',[],$base);
check($unlocked['desktop_pickups']['unlocked'] && $unlocked['desktop_pickups']['next_spawn_at']===$base+1200 && $unlocked['desktop_pickups']['items']===[],'Level seven starts an automatic twenty-minute timer without immediate bonus');
check(((array)$unlocked['inventory'])['desktop_pickups']===1,'Level seven automatic reward is granted without equipment');
check(callPet('dropclock','state',[],$base+1199)['desktop_pickups']['items']===[],'No early drop');
function pickupClock(int $time,bool $appears): array {
    global $db;
    $db->beginTransaction();
    try { $result=pet_pickups_state($db,'dropclock',['level'=>7],$time,static fn(int $min,int $max):int=>$max===1?($appears?1:0):$min);$db->commit();return $result; }
    catch(Throwable $e){$db->rollBack();throw $e;}
}
$miss=pickupClock($base+1200,false);
check($miss['items']===[] && $miss['next_spawn_at']===$base+2400,'An empty probability roll advances schedule by twenty minutes');
check(pickupClock($base+1201,true)['items']===[],'Polling after a miss never rerolls early');
$first=pickupClock($base+2400,true)['items'];
check(count($first)===1 && $first[0]['expires_at']===$base+13200 && isset(pet_pickup_catalog()[$first[0]['kind']]),'Successful roll creates one random drop lasting three hours');
check(callPet('dropclock','state',[],$base+2400)['desktop_pickups']['items']===$first,'Repeated snapshots do not create duplicate drops');
for($i=3;$i<=10;$i++)$accumulated=pickupClock($base+1200*$i,true)['items'];
check(count($accumulated)===9 && count(array_unique(array_column($accumulated,'slot')))===9,'Three hours of twenty-minute rolls fit in distinct slots');
$roll=pickupClock($base+13200,true)['items'];
check(count($roll)===9 && !in_array($first[0]['id'],array_column($roll,'id'),true),'At three-hour boundary the old drop disappears before a new one appears');
check(count(pickupClock($base+86400,true)['items'])===1,'Returning after a day rolls once with no offline backfill');
pets_query($db,"UPDATE pet_care SET pickup_next_at=? WHERE user_id='dropclock'",[$base+90000]);
check(pickupClock($base+86400,false)['next_spawn_at']===$base+87600,'An old thirty-minute deadline is capped at twenty minutes');
$legacy=auth_random_id();pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',[$legacy,'dropclock','coin-spin',11,$base+70000,$base+91600]);
check(!in_array($legacy,array_column(pickupClock($base+86401,false)['items'],'id'),true),'Legacy six-hour drops immediately respect the new three-hour expiry');
pets_query($db,"INSERT INTO aquarium_profiles(user_id,initialized,coins) VALUES('dropowner',1,200)");
$sum=0;
foreach(pet_pickup_catalog() as $kind=>$amount){
    $drop=auth_random_id();pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',[$drop,'dropowner',$kind,0,$base,$base+21600]);
    denied(fn()=>callPet('dropother','collect_pickup',['pickup'=>$drop],$base),404);
    $claim=['action'=>'collect_pickup','pickup'=>$drop,'operation_id'=>bin2hex(random_bytes(16)),'coins'=>99999];
    $sum+=$amount;
    foreach([$claim,$claim,array_replace($claim,['operation_id'=>bin2hex(random_bytes(16))])] as $request)$claimed=pets_request($db,'dropowner',$request,$base);
    check($claimed['account_wallet']['coins']===200+$sum,'Exact server reward once for '.$kind.' despite retries and spoofed amount');
}
$ledger=pets_query($db,"SELECT COUNT(*),SUM(delta) FROM aquarium_wallet_entries WHERE user_id='dropowner' AND reason='pet_desktop_pickup'")->fetch(PDO::FETCH_NUM);
check((int)$ledger[0]===4 && (int)$ledger[1]===50,'Each desktop drop has one wallet ledger entry');
$expired=auth_random_id();pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',[$expired,'dropowner','coin-spin',0,$base-21600,$base]);
denied(fn()=>callPet('dropowner','collect_pickup',['pickup'=>$expired],$base),409);
check(callPet('dropowner','state',[],$base)['account_wallet']['coins']===250,'Expired pickup never grants coins');
$fresh=auth_random_id();pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',[$fresh,'dropwallet','power-star',0,$base,$base+21600]);
$newWallet=callPet('dropwallet','collect_pickup',['pickup'=>$fresh],$base);
check($newWallet['account_wallet']['initialized'] && $newWallet['account_wallet']['coins']===AQUARIUM_INITIAL_COINS+5,'First pickup safely initializes the shared wallet with its normal initial grant');
check(callPet('dropwallet','collect_pickup',['pickup'=>$fresh],$base)['account_wallet']['coins']===AQUARIUM_INITIAL_COINS+5,'Wallet initialization and pickup cannot be repeated');
denied(fn()=>callPet('dropowner','collect_pickup',['pickup'=>[]],$base),400);
denied(fn()=>callPet('dropowner','collect_pickup',['pickup'=>'wrong'],$base),400);

// Only an active visit reaching its deadline grants the sender one closed chest.
$chestTime=$base+200000;
foreach(['chestguest','chesthost','cheststranger'] as $id){pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$id,$id]);callPet($id,'state',[],$chestTime);}
callPet('chesthost','state',[],$chestTime);
$visit=callPet('chestguest','visit',['target'=>'chesthost'],$chestTime);
$session=$visit['sessions'][0]['id'];
check($visit['desktop_pickups']['items']===[],'An outgoing visit never awards the chest early');
$returned=callPet('chestguest','session_end',['session'=>$session],$chestTime+599);
check($returned['sessions']===[] && $returned['desktop_pickups']['items']===[],'Guest manually returning one second early gets no chest');
check(callPet('chestguest','session_end',['session'=>$session],$chestTime+600)['desktop_pickups']['items']===[],'Manually ended visit never rewards on retry at the deadline');

callPet('chesthost','state',[],$chestTime+601);
$visit=callPet('chestguest','visit',['target'=>'chesthost'],$chestTime+601);
$hostEnded=$visit['sessions'][0]['id'];
callPet('chesthost','session_end',['session'=>$hostEnded],$chestTime+602);
check(callPet('chestguest','state',[],$chestTime+1201)['desktop_pickups']['items']===[],'Host ending a visit early also grants no chest at the original deadline');
check((int)pets_query($db,'SELECT COUNT(*) FROM pet_sessions WHERE id IN (?,?) AND return_chest_id IS NOT NULL',[$session,$hostEnded])->fetchColumn()===0,'Early returns create no reward markers');

callPet('chesthost','state',[],$chestTime+1202);
$visit=callPet('chestguest','visit',['target'=>'chesthost'],$chestTime+1202);
$deadline=$visit['sessions'][0]['expires_at'];
check(callPet('chestguest','state',[],$deadline-1)['desktop_pickups']['items']===[],'An active visit has no chest one second before its deadline');
$returned=callPet('chestguest','state',[],$deadline);
$chests=$returned['desktop_pickups']['items'];$chest=$chests[0];
check($returned['sessions']===[] && count($chests)===1 && $chest['kind']==='chest-open' && !$returned['desktop_pickups']['unlocked'] && $returned['me']['care']['level']===1,'Level-one guest gets a chest at automatic expiry without unlocking random drops');
check($chest['coins_min']===10 && $chest['coins_max']===30 && !isset($chest['coins']) && $chest['expires_at']===$deadline+10800,'Closed chest exposes reward range and three-hour expiry, not its contents');
check(callPet('chesthost','state',[],$deadline)['desktop_pickups']['items']===[],'Host receives no guest return reward');
check(count(callPet('chestguest','state',[],$deadline)['desktop_pickups']['items'])===1,'Repeated expiry processing never duplicates chests');
denied(fn()=>callPet('cheststranger','collect_pickup',['pickup'=>$chest['id']],$deadline),403);
$beforeChest=callPet('chestguest','state',[],$deadline)['account_wallet'];
$opened=callPet('chestguest','collect_pickup',['pickup'=>$chest['id'],'coins'=>999999],$deadline);
$earned=$opened['account_wallet']['coins']-($beforeChest['initialized']?$beforeChest['coins']:AQUARIUM_INITIAL_COINS);
check($earned>=10 && $earned<=30 && $opened['desktop_pickups']['items']===[],'Opening a return chest grants server-selected 10 to 30 gold once');
$again=callPet('chestguest','collect_pickup',['pickup'=>$chest['id']],$deadline+1);
check($again['account_wallet']===$opened['account_wallet'],'Alternate operation retry keeps the same chest payout');
$chestRow=pets_query($db,'SELECT reward_coins,collected_at FROM pet_desktop_pickups WHERE id=?',[$chest['id']])->fetch(PDO::FETCH_ASSOC);
check((int)$chestRow['reward_coins']===$earned && (int)$chestRow['collected_at']===$deadline,'Actual randomized reward is persisted with the opening');
callPet('chesthost','state',[],$deadline+2);
$visit=callPet('chestguest','visit',['target'=>'chesthost'],$deadline+2);
$atDeadline=$visit['sessions'][0]['expires_at'];
$auto=callPet('chestguest','session_end',['session'=>$visit['sessions'][0]['id']],$atDeadline);
check(count($auto['desktop_pickups']['items'])===1,'At the deadline expiry settles before an arriving manual request');
$late=callPet('chestguest','state',[],$atDeadline+10800);
check($late['desktop_pickups']['items']===[],'Old return chests expire three hours after the actual return');
$later=$atDeadline+10800;
callPet('chesthost','state',[],$later);
$focus=callPet('chestguest','focus',['target'=>'chesthost'],$later);
callPet('chestguest','session_end',['session'=>$focus['sessions'][0]['id']],$later+1);
check(callPet('chestguest','state',[],$later+1)['desktop_pickups']['items']===[],'Ending focus grants no return chest');
$invite=auth_random_id();pets_query($db,'INSERT INTO pet_sessions(id,kind,sender,recipient,status,expires_at,duration_seconds,started_at) VALUES(?,?,?,?,?,?,?,?)',[$invite,'visit','chestguest','chesthost','invited',$later+100,600,0]);
callPet('chestguest','session_end',['session'=>$invite],$later+2);
check(callPet('chestguest','state',[],$later+2)['desktop_pickups']['items']===[],'Cancelled invitations grant no chest');
// Gathering parties render the same roster on every member's desktop and settle care by the minute.
foreach (['party_a','party_b','party_c','party_d','party_e'] as $user) {
    pets_query($db,'INSERT INTO auth_users(id,username) VALUES(?,?)',[$user,$user]);
}
$partyTime=$later+20000;
foreach (['party_a','party_b','party_c','party_d','party_e'] as $user) callPet($user,'state',[],$partyTime);
$started=callPet('party_a','party_join',['target'=>'party_b'],$partyTime);
$room=$started['party']['id'];
check($room!=='' && count($started['party']['members'])===2 && $started['party']['members'][0]['user_id']!==$started['party']['members'][1]['user_id'],'Either participant starts a shared party room without invitation acceptance');
$both=callPet('party_b','state',[],$partyTime);
check($both['party']['id']===$room && count($both['party']['members'])===2,'Both desktops receive the same party roster');
$beforeHungerTick=callPet('party_a','state',[],$partyTime+179)['me']['care'];
check($beforeHungerTick['hunger']===60 && $beforeHungerTick['mood']===72,'Two mood ticks occur before the first hunger tick');
callPet('party_b','state',[],$partyTime+180);
callPet('party_c','party_join',['target'=>'party_b'],$partyTime+180);
$three=callPet('party_a','state',[],$partyTime+180);
check(count($three['party']['members'])===3 && count(callPet('party_c','state',[],$partyTime+180)['party']['members'])===3,'A third cat joins an existing gathering and all participants see three cats');
$careA=$three['me']['care'];
check($careA['hunger']===59 && $careA['mood']===73,'Party loses one hunger every three minutes and gains one mood per minute');
check(callPet('party_c','state',[],$partyTime+359)['me']['care']['hunger']===60 &&
    callPet('party_c','state',[],$partyTime+360)['me']['care']['hunger']===59,'Hunger ticks follow each cat’s own join time');
callPet('party_a','party_leave',['party'=>$room],$partyTime+900);
$leftA=callPet('party_a','state',[],$partyTime+900);
check($leftA['party']===null && count($leftA['desktop_pickups']['items'])===1,'Leaving after fifteen minutes grants a return chest');
$stillTogether=callPet('party_b','state',[],$partyTime+900);
check(count($stillTogether['party']['members'])===2,'One participant leaving does not end a larger gathering');
callPet('party_b','party_leave',['party'=>$room],$partyTime+900);
$last=callPet('party_c','state',[],$partyTime+900);
check($last['party']===null && count($last['desktop_pickups']['items'])===0,'Last remaining member auto-returns and a sub-fifteen-minute guest earns no chest');
foreach (['party_d','party_e'] as $user) callPet($user,'state',[],$partyTime+2000);
pets_query($db,'UPDATE pet_care SET hunger=2,mood=50 WHERE user_id=?',['party_d']);
pets_query($db,'UPDATE pet_care SET hunger=10,mood=50 WHERE user_id=?',['party_e']);
$hungry=callPet('party_d','party_join',['target'=>'party_e'],$partyTime+2000);
$hungryRoom=$hungry['party']['id'];
$beforeReturn=callPet('party_d','state',[],$partyTime+2359);
check($beforeReturn['party']['id']===$hungryRoom && $beforeReturn['me']['care']['hunger']===1,'The cat remains at the party until its last full hunger interval');
$homeD=callPet('party_d','state',[],$partyTime+2420);
$homeE=callPet('party_e','state',[],$partyTime+2420);
check($homeD['party']===null && $homeE['party']===null,'Exhausted cat returns home and dissolves a room when only one member remains');
check($homeD['me']['care']['hunger']===0 && $homeD['me']['care']['mood']===56 &&
    $homeE['me']['care']['hunger']===8 && $homeE['me']['care']['mood']===56,'Late polls settle both cats only through the exact return time');
check(pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender='party_d' AND kind='party_hungry'")->fetchColumn()==1,'Automatic hunger return has a distinct event');
check(pets_query($db,'SELECT COUNT(*) FROM pet_desktop_pickups WHERE user_id IN (?,?) AND kind=\'chest-open\' AND spawned_at BETWEEN ? AND ?', ['party_d','party_e',$partyTime+2000,$partyTime+2420])->fetchColumn()==0,'An early hunger return earns no fifteen-minute chest');

// Occupied desktop queues chests instead of replacing existing treasure.
foreach(range(0,11) as $slot)pets_query($db,'INSERT INTO pet_desktop_pickups(id,user_id,kind,slot,spawned_at,expires_at) VALUES(?,?,?,?,?,?)',[auth_random_id(),'chestguest','coin-spin',$slot,$later+3,$later+10803]);
callPet('chesthost','state',[],$later+3);$visit=callPet('chestguest','visit',['target'=>'chesthost'],$later+3);
$queued=callPet('chestguest','state',[],$later+603);
check($queued['desktop_pickups']['items']===[] && (int)pets_query($db,"SELECT COUNT(*) FROM pet_desktop_pickups WHERE user_id='chestguest' AND kind='chest-open' AND slot=255")->fetchColumn()===1,'Full desktop queues return chest without deleting another item');
pets_query($db,"DELETE FROM pet_desktop_pickups WHERE user_id='chestguest' AND slot=3");
$ready=callPet('chestguest','state',[],$later+604)['desktop_pickups']['items'];
check(count($ready)===1 && $ready[0]['kind']==='chest-open' && $ready[0]['slot']===3,'Queued chest claims the first available desktop space');

require __DIR__.'/fixtures/pet_wand_checks.php';
require __DIR__.'/fixtures/pet_party_interaction_checks.php';

echo "PASS $checks pet social checks\n";

