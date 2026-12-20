<?php
declare(strict_types=1);
if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }
require_once __DIR__ . '/pet_care.php';
require_once __DIR__ . '/pet_water.php';
require_once __DIR__ . '/pet_parties.php';
require_once __DIR__ . '/pet_wand.php';
require_once __DIR__ . '/pet_party_interactions.php';

const PET_VISIT_CAPACITY = 5;
const PET_OUTFIT_BYTES = 8 * 1024 * 1024;
const PET_PLAZA_BYTES = 4 * 1024 * 1024;

function pets_query(PDO $db, string $sql, array $args = []): PDOStatement {
    $stmt = $db->prepare($sql); $stmt->execute($args); return $stmt;
}
function pets_error(string $message, int $status = 400): never {
    throw new ApiError('pet_social_error', $message, $status);
}
function pets_profile(PDO $db, string $id): array {
    $row = pets_query($db, 'SELECT * FROM pet_profiles WHERE user_id=?', [$id])->fetch(PDO::FETCH_ASSOC);
    if ($row) return $row;
    $name = pets_query($db, 'SELECT username FROM auth_users WHERE id=?', [$id])->fetchColumn();
    if ($name === false) pets_error('账号不存在。', 404);
    pets_query($db, 'INSERT INTO pet_profiles(user_id,friend_code,name,outfit_json) VALUES(?,?,?,?)',
        [$id, strtoupper(bin2hex(random_bytes(5))), mb_substr((string)$name . '的小猫', 0, 40), '{"coat":"tuxedo","cats":[]}']);
    return pets_profile($db, $id);
}
function pets_public(array $row, bool $selectedOnly = false): array {
    $outfit=json_decode($row['outfit_json'],true,512,JSON_THROW_ON_ERROR);
    if ($selectedOnly) {
        $outfit['cats']=array_values(array_filter($outfit['cats'],static fn(array $cat): bool => $cat['id']===$outfit['coat']));
    }
    return ['user_id'=>$row['user_id'], 'name'=>$row['name'], 'outfit'=>$outfit,
        'revision'=>(int)$row['revision']];
}
function pets_pair(string $a, string $b): string {
    return strcmp($a, $b) < 0 ? "$a:$b" : "$b:$a";
}
function pets_assert_session_available(PDO $db, string $kind, string $sender, string $recipient, int $now): void {
    if ($kind !== 'visit') {
        $busy=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind=? AND status='active' AND expires_at>? AND (sender IN (?,?) OR recipient IN (?,?))",[$kind,$now,$sender,$recipient,$sender,$recipient])->fetchColumn();
        if ((int)$busy>0) pets_error('已有进行中的专注，请先结束。',409);
        return;
    }
    $duplicate=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND sender=? AND recipient=?",[$now,$sender,$recipient])->fetchColumn();
    if ((int)$duplicate>0) pets_error('你的小猫已经在这里串门了。',409);
    $away=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND sender=?",[$now,$sender])->fetchColumn();
    if ((int)$away>0) pets_error('你的小猫正在别处串门，请先结束。',409);
    $hosting=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND recipient=?",[$now,$sender])->fetchColumn();
    if ((int)$hosting>0) pets_error('你家还有来串门的小猫，请先结束接待。',409);
    $hostAway=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND sender=?",[$now,$recipient])->fetchColumn();
    if ((int)$hostAway>0) pets_error('对方的小猫正在别处串门，暂时不能接待。',409);
    $visitors=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND recipient=?",[$now,$recipient])->fetchColumn();
    if ((int)$visitors>=PET_VISIT_CAPACITY) pets_error('对方已有 5 只小猫来串门，请等一只离开后再来。',409);
}
function pets_kuro(mixed $raw): array {
    $values = is_object($raw) ? get_object_vars($raw) : $raw;
    if (!is_array($values) || ($values['version']??null)!==1) pets_error('不支持的猫咪外观版本。');
    $schema=json_decode(file_get_contents(__DIR__.'/pet_appearance_schema.json'),true,512,JSON_THROW_ON_ERROR);
    $clean=[];
    foreach ($values as $key=>$v) {
        $rule=$schema[$key]??null;
        if (!$rule) pets_error('未知猫咪外观参数。');
        $valid=match($rule['kind']) {
            'color'=>is_string($v) && preg_match('/\A#[a-f0-9]{6}\z/i',$v)===1,
            'bool'=>is_bool($v),
            'enum'=>in_array($v,$rule['values'],true),
            'number'=>(is_int($v)||is_float($v)) && is_finite((float)$v) && $v>=$rule['min'] && $v<=$rule['max'],
            default=>false
        };
        if (!$valid) pets_error('猫咪外观参数无效。');
        $clean[$key]=$v;
    }
    return $clean;
}
function pets_outfit(mixed $raw, bool $extended = false): array {
    $o = is_object($raw) ? get_object_vars($raw) : $raw;
    if (!is_array($o) || !is_string($o['coat'] ?? null) || !preg_match('/\A[a-z0-9_-]{1,48}\z/', $o['coat'])) pets_error('猫咪外观无效。');
    $cats = $o['cats'] ?? [];
    if (!is_array($cats) || !array_is_list($cats) || count($cats)>16) pets_error('最多保存 16 只自定义猫。');
    $clean = []; $ids = [];
    foreach ($cats as $rawCat) {
        $c = (array)$rawCat;
        if (!is_string($c['id'] ?? null) || !preg_match('/\A[a-z0-9_-]{1,48}\z/', $c['id']) || in_array($c['id'],$ids,true)) pets_error('猫咪编号无效。');
        $ids[]=$c['id'];
        $item=['id'=>$c['id'], 'name'=>mb_substr((string)($c['name']??'我的猫'),0,40)];
        foreach (['fur','patch','accent','eye','eye2'] as $key) {
            $color=$c[$key]??($key==='eye2'?($c['eye']??''):null);
            if (!is_string($color) || !preg_match('/\A#[a-f0-9]{6}\z/i', $color)) pets_error('猫咪颜色无效。');
            $item[$key]=$color;
        }
        if (!in_array($c['pattern']??'', ['solid','bicolor','tabby','calico'],true)) pets_error('猫咪花纹无效。');
        $item['pattern']=$c['pattern']; $item['spots']=[];
        $spots=$c['spots']??[];
        if (!is_array($spots) || count($spots)>24) pets_error('猫咪斑点数量无效。');
        foreach ($spots as $rawSpot) {
            $s=(array)$rawSpot; $spot=[];
            if (!in_array($s['part']??'', ['head','body'],true)) pets_error('斑点位置无效。');
            $spot['part']=$s['part'];
            foreach (['x'=>[0,1],'y'=>[0,1],'rx'=>[0.005,0.6],'ry'=>[0.005,0.6],'rotation'=>[0,360],'opacity'=>[0,1]] as $key=>$range) {
                $v=$s[$key]??null;
                if (!is_numeric($v) || !is_finite((float)$v) || $v<$range[0] || $v>$range[1]) pets_error('斑点参数无效。');
                $spot[$key]=(float)$v;
            }
            if (!is_string($s['color']??null) || !preg_match('/\A#[a-f0-9]{6}\z/i',$s['color'])) pets_error('斑点颜色无效。');
            $spot['color']=$s['color']; $item['spots'][]=$spot;
        }
        if (array_key_exists('kuro',$c)) $item['kuro']=pets_kuro($c['kuro']);
        if (isset($c['plaza'])) {
            $plaza=is_object($c['plaza'])?get_object_vars($c['plaza']):$c['plaza'];
            if (!is_array($plaza) || array_is_list($plaza) ||
                array_diff(array_keys($plaza), ['sprite2d','procedural3d','glb3d','accessories','fur','customParts2D','customParts3D','characterType']) ||
                strlen(json_encode($plaza,JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR))>($extended?PET_PLAZA_BYTES:24576)) pets_error('广场外观数据无效或过大。');
            if (array_key_exists('characterType',$plaza) &&
                !in_array($plaza['characterType'],['cat','animal','anime','mascot','meme'],true)) pets_error('广场角色分类无效。');
            $item['plaza']=$plaza;
        }
        $clean[]=$item;
    }
    $builtins=['tuxedo','orange','tabby','calico','siamese','black','white','blue','gray-white','orange-white','tortie','cream','silver'];
    if (!in_array($o['coat'],$builtins,true) && !in_array($o['coat'],$ids,true)) pets_error('找不到选中的猫咪。');
    $outfit=['coat'=>$o['coat'],'cats'=>$clean];
    if ($extended && array_key_exists('desktop',$o)) {
        $desktop=(array)$o['desktop'];
        foreach ($desktop as $key=>$value) {
            $valid=match($key) {
                'renderMode'=>in_array($value,['2d','3d'],true),
                'keyboardLayout'=>in_array($value,['65','87','98','104'],true),
                'mouseStyle'=>in_array($value,['classic','critter'],true),
                'leftMouse'=>is_bool($value),
                default=>false
            };
            if (!$valid) pets_error('猫咪桌面样式无效。');
        }
        if ($desktop) $outfit['desktop']=$desktop;
    }
    return $outfit;
}
function pets_expire(PDO $db, int $now): void {
    $rows=pets_query($db,"SELECT * FROM pet_sessions WHERE status IN ('invited','active') AND expires_at<=?",[$now])->fetchAll(PDO::FETCH_ASSOC);
    foreach ($rows as $s) {
        pet_visit_return_chest($db,$s,(int)$s['expires_at']);
        $finished=$s['kind']==='focus' && $s['status']==='active';
        pets_query($db,'UPDATE pet_sessions SET status=? WHERE id=?',[$finished?'completed':'expired',$s['id']]);
        if ($finished) foreach ([$s['sender'],$s['recipient']] as $id) {
            pets_query($db,'UPDATE pet_profiles SET coins=coins+10 WHERE user_id=?',[$id]);
            pet_care_ensure($db,$id,$now);
            pets_query($db,'UPDATE pet_care SET experience=experience+15 WHERE user_id=?',[$id]);
            pet_event($db,$id,$id,'focus_done',$now);
        }
    }
    pets_query($db,'DELETE FROM pet_events WHERE created_at<?',[$now-604800]);
    pets_query($db,"DELETE FROM pet_operations WHERE created_at<? AND operation_id NOT LIKE 'water-%'",[$now-604800]);
}
/** Resolve the current visit home before sharing any short-lived input signal. */
function pets_visit_members(PDO $db, string $id, int $now): array {
    $own=pets_query($db,"SELECT sender,recipient FROM pet_sessions WHERE kind='visit' AND status='active' AND expires_at>? AND (sender=? OR recipient=?) ORDER BY id LIMIT 1",[$now,$id,$id])->fetch(PDO::FETCH_ASSOC);
    if (!$own) return [];
    $home=$own['recipient'];
    $guests=pets_query($db,"SELECT sender FROM pet_sessions WHERE kind='visit' AND status='active' AND recipient=? AND expires_at>? ORDER BY sender",[$home,$now])->fetchAll(PDO::FETCH_COLUMN);
    return array_slice(array_values(array_unique(array_merge([$home],$guests))),0,PET_VISIT_CAPACITY+1);
}
function pets_input_activity(PDO $db, string $id, mixed $activity, int $now): void {
    if ($activity instanceof stdClass) $activity=get_object_vars($activity);
    if (!is_array($activity) || count($activity)!==4 || array_diff(array_keys($activity),['epoch','seq','typing','mouse'])
        || !is_string($activity['epoch']??null) || !preg_match('/\A[a-fA-F0-9]{32}\z/',$activity['epoch'])
        || !is_int($activity['seq']??null) || $activity['seq']<0 || $activity['seq']>9007199254740991
        || !is_int($activity['typing']??null) || $activity['typing']<0 || $activity['typing']>8
        || !is_int($activity['mouse']??null) || $activity['mouse']<0 || $activity['mouse']>4) pets_error('动作信号无效。');
    $party=pet_party_member($db,$id);
    $members=$party ? array_column(pet_party_rows($db,$party['party_id']),'user_id') : pets_visit_members($db,$id,$now);
    if (!$members) return;
    $previous=pets_query($db,'SELECT epoch,seq FROM pet_input_activity WHERE user_id=?',[$id])->fetch(PDO::FETCH_ASSOC);
    if ($previous && $previous['epoch']===$activity['epoch'] && (int)$previous['seq']>=$activity['seq']) return;
    if ($previous) pets_query($db,'UPDATE pet_input_activity SET home_id=?,epoch=?,seq=?,typing=?,mouse=?,updated_at=? WHERE user_id=?',[$members[0],$activity['epoch'],$activity['seq'],$activity['typing'],$activity['mouse'],$now,$id]);
    else pets_query($db,'INSERT INTO pet_input_activity(user_id,home_id,epoch,seq,typing,mouse,updated_at) VALUES(?,?,?,?,?,?,?)',[$id,$members[0],$activity['epoch'],$activity['seq'],$activity['typing'],$activity['mouse'],$now]);
}
function pets_snapshot(PDO $db, string $id, int $now, string $search = '', ?int $nowMs = null): array {
    $me=pets_profile($db,$id); $directory=[];
    $myCare=pet_care_view(pet_care_ensure($db,$id,$now));
    $pickups=pet_pickups_state($db,$id,$myCare,$now);
    $search=mb_substr(trim($search),0,80);
    $pattern='%'.str_replace(['!','%','_'],['!!','!%','!_'],$search).'%';
    $rows=pets_query($db,"SELECT p.user_id,p.name,p.revision,u.username FROM pet_profiles p JOIN auth_users u ON u.id=p.user_id WHERE p.user_id<>? AND u.status='active' AND (?='' OR p.name LIKE ? ESCAPE '!' OR u.username LIKE ? ESCAPE '!' OR p.friend_code=?) ORDER BY p.name,p.user_id LIMIT 51",[$id,$search,$pattern,$pattern,strtoupper($search)])->fetchAll(PDO::FETCH_ASSOC);
    $online=[]; $busy=[]; $incoming=[]; $visiting=[]; $parties=[]; $partyCounts=[];
    foreach (pets_query($db,'SELECT user_id,party_id FROM pet_party_members')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $parties[$row['user_id']]=$row['party_id'];
        $partyCounts[$row['party_id']]=($partyCounts[$row['party_id']]??0)+1;
    }
    foreach(pets_query($db,'SELECT user_id FROM pet_presence WHERE last_seen_at>=?',[$now-30])->fetchAll(PDO::FETCH_ASSOC) as $r) $online[$r['user_id']]=true;
    foreach(pets_query($db,"SELECT kind,sender,recipient FROM pet_sessions WHERE status='active' AND expires_at>?",[$now])->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $busy[$r['sender']]=true; $busy[$r['recipient']]=true;
        if ($r['kind']==='visit') { $visiting[$r['sender']]=true; $incoming[$r['recipient']]=($incoming[$r['recipient']]??0)+1; }
    }
    foreach (array_slice($rows,0,50) as $row) {
        $care=pets_query($db,'SELECT * FROM pet_care WHERE user_id=?',[$row['user_id']])->fetch(PDO::FETCH_ASSOC);
        $directory[]=['user_id'=>$row['user_id'],'name'=>$row['name'],'revision'=>(int)$row['revision'],'username'=>$row['username'],'status'=>'accepted','incoming'=>false,
            'presence'=>isset($online[$row['user_id']])?(isset($busy[$row['user_id']])?'busy':'online'):'offline',
            'care'=>$care?pet_care_view($care):null,'incoming_visitors'=>$incoming[$row['user_id']]??0,'visiting'=>isset($visiting[$row['user_id']]),
            'party_id'=>$parties[$row['user_id']]??null,'party_size'=>$partyCounts[$parties[$row['user_id']]??'']??0];
    }
    $sessions=pets_query($db,"SELECT * FROM pet_sessions WHERE (sender=? OR recipient=?) AND status IN ('invited','active') ORDER BY expires_at",[$id,$id])->fetchAll(PDO::FETCH_ASSOC);
    foreach ($sessions as &$s) {
        $other=$s['sender']===$id?$s['recipient']:$s['sender']; $s['other']=pets_public(pets_profile($db,$other),true);
        $s['other']['care']=pet_care_view(pet_care_ensure($db,$other,$now));
        foreach (['expires_at','duration_seconds','started_at'] as $key) $s[$key]=(int)$s[$key];
    } unset($s);
    $events=pets_query($db,'SELECT e.*,p.name AS sender_name,q.name AS recipient_name FROM pet_events e LEFT JOIN pet_profiles p ON p.user_id=e.sender LEFT JOIN pet_profiles q ON q.user_id=e.recipient WHERE (e.sender=? OR e.recipient=?) AND e.created_at>=? ORDER BY e.created_at DESC,e.id DESC LIMIT 30',[$id,$id,$now-604800])->fetchAll(PDO::FETCH_ASSOC);
    $party=pet_party_member($db,$id);
    $nowMs ??= $now * 1000;
    $wandAvailable=pet_wand_available($db);
    $wand=$wandAvailable?pet_wand_snapshot($db,$id,$party,$nowMs):null;
    $partyMembers=$party ? pet_party_rows($db,$party['party_id']) : [];
    $members=$party ? array_column($partyMembers,'user_id') : pets_visit_members($db,$id,$now);
    $roster=[]; $activity=[];
    foreach ($members as $member) {
        $roster[]=pets_public(pets_profile($db,$member),true)+['care'=>pet_care_view(pet_care_ensure($db,$member,$now))];
        $signal=pets_query($db,'SELECT user_id,epoch,seq,typing,mouse,updated_at FROM pet_input_activity WHERE user_id=? AND home_id=? AND updated_at>=? AND updated_at<=?',[$member,$members[0],$now-5,$now])->fetch(PDO::FETCH_ASSOC);
        if ($signal) { foreach (['seq','typing','mouse','updated_at'] as $field) $signal[$field]=(int)$signal[$field]; $activity[]=$signal; }
    }
    $partyInteractions=pet_party_interactions_available($db);
    $partyView=$party ? ['id'=>$party['party_id'],'joined_at'=>(int)$party['joined_at'],'members'=>$roster] : null;
    if ($partyView && $partyInteractions) {
        $partyView['interactions']=pet_party_interactions_view($db,$id,$party['party_id'],$partyMembers,$nowMs,$wandAvailable);
    }
    return ['me'=>pets_public($me)+['friend_code'=>$me['friend_code'],'coins'=>(int)$me['coins'],'reward_day'=>$me['reward_day'],
        'care'=>$myCare,'incoming_visitors'=>$incoming[$id]??0,'visiting'=>isset($visiting[$id])], 'inventory'=>(object)pet_inventory($db,$id),
        'shop'=>array_values(array_filter(pet_shop(),static fn(array $item): bool=>$item['id']!=='teaser_wand' || $wand!==null)),
        'rewards'=>pet_rewards(),'account_wallet'=>pet_account_wallet($db,$id),
        'directory'=>$directory,'directory_more'=>count($rows)>50,'directory_search'=>$search,
        'friends'=>$directory,'sessions'=>$sessions,'events'=>$events,'server_time'=>$now,'visit_capacity'=>PET_VISIT_CAPACITY,'water_nudges_available'=>pet_water_available($db),
        'party'=>$partyView,
        'party_capacity'=>PET_PARTY_CAPACITY,'wand'=>$wand,
        'visit_roster'=>$party?[]:$roster,'input_activity'=>$activity,'desktop_pickups'=>$pickups,'capabilities'=>['party'=>true,'party_interactions'=>$partyInteractions,'feed_fish'=>true,'visit_input'=>true,'kuro_appearance_v1'=>true,'kuro_appearance_521'=>true,'kuro_plaza'=>true,'kuro_plaza_parts'=>true,'kuro_plush_fur'=>true,'kuro_plush_fur_config'=>true,'kuro_face_yuumi'=>true,'kuro_character_type'=>true,'outfit_desktop_v1'=>true,'desktop_pickups'=>true]];
}
function pets_request(PDO $db, string $id, array $body, int $now, ?int $nowMs = null): array {
    $op=(string)($body['action']??'state');
    $nowMs ??= $now * 1000;
    $db->beginTransaction();
    try {
        pets_query($db,'SELECT id FROM pet_social_lock WHERE id=1' . ($db->getAttribute(PDO::ATTR_DRIVER_NAME)==='sqlite'?'':' FOR UPDATE'))->fetchColumn();
        pets_profile($db,$id); pet_presence_touch($db,$id,$now); pets_expire($db,$now);
        pet_party_tick($db,$id,$now);
        if (!in_array($op,['state','browse'],true)) {
            $key=$body['operation_id']??'';
            if (!is_string($key) || !preg_match('/\A[a-zA-Z0-9-]{16,64}\z/',$key)) pets_error('操作编号无效。');
            $operationBody=$body;
            if ($op==='party_interact') unset($operationBody['search']);
            $hash=hash('sha256',json_encode($operationBody,JSON_THROW_ON_ERROR));
            $old=pets_query($db,'SELECT body_hash FROM pet_operations WHERE user_id=? AND operation_id=?',[$id,$key])->fetchColumn();
            if ($old!==false) {
                if ($old!==$hash) pets_error('操作编号已被其他请求使用。',409);
            } else {
                if ($op==='party_interact') pet_party_interact($db,$id,$body,$nowMs);
                elseif (!pet_wand_action($db,$id,$op,$body,$nowMs)) pets_apply($db,$id,$op,$body,$now,$nowMs);
                pets_query($db,'INSERT INTO pet_operations VALUES(?,?,?,?)',[$id,$key,$hash,$now]);
            }
        }
        if (array_key_exists('activity',$body)) {
            if ($op!=='state') pets_error('动作信号只能随状态同步。');
            pets_input_activity($db,$id,$body['activity'],$now);
        }
        $result=pets_snapshot($db,$id,$now,(string)($body['search']??''),$nowMs); $db->commit(); return $result;
    } catch (Throwable $e) { if ($db->inTransaction()) $db->rollBack(); throw $e; }
}
function pets_apply(PDO $db, string $id, string $op, array $b, int $now, int $nowMs): void {
    if ($op==='party_leave') { pet_party_leave($db,$id,(string)($b['party']??''),$nowMs); return; }
    if ($op==='collect_pickup') { pet_collect_pickup($db,$id,$b,$now); return; }
    if (pet_care_action($db,$id,$op,$b,$now)) return;
    if ($op==='profile') {
        $me=pets_profile($db,$id);
        if (!is_int($b['revision']??null) || (int)$me['revision']!==$b['revision']) throw new ApiError('pet_revision_conflict','外观已在另一台设备更新，请先同步。',409);
        $name=trim((string)($b['name']??$me['name'])); if ($name==='' || mb_strlen($name)>40) pets_error('猫咪名字需要 1–40 个字。');
        $appearanceVersion=$b['appearance_version']??0;
        $previous=json_decode($me['outfit_json'],true,512,JSON_THROW_ON_ERROR);
        if (!array_key_exists('outfit',$b) && $appearanceVersion===9) {
            pets_query($db,'UPDATE pet_profiles SET name=? WHERE user_id=?',[$name,$id]); return;
        }
        $outfit=pets_outfit($b['outfit']??null,$appearanceVersion===9);
        if ($appearanceVersion!==9 && isset($previous['desktop'])) $outfit['desktop']=$previous['desktop'];
        if (!in_array($appearanceVersion,[8,9],true)) {
            $previousCats=array_column($previous['cats']??[],null,'id');
            foreach ($outfit['cats'] as &$cat) {
                $previousCat=$previousCats[$cat['id']]??[];
                if (isset($cat['plaza'])) {
                    unset($cat['plaza']['characterType']);
                    if (isset($previousCat['plaza']['characterType'])) $cat['plaza']['characterType']=$previousCat['plaza']['characterType'];
                    if (!$cat['plaza']) unset($cat['plaza']);
                }
                if ($appearanceVersion===7) continue;
                $old=$previousCat['kuro']??null;
                if (!in_array($appearanceVersion,[1,2,3,4,5,6],true) && $old && !isset($cat['kuro'])) $cat['kuro']=$old;
                if (($old['faceShape']??null)==='yuumi') {
                    $cat['kuro']??=['version'=>1];
                    $cat['kuro']['faceShape']='yuumi';
                } elseif (($cat['kuro']['faceShape']??null)==='yuumi') {
                    unset($cat['kuro']['faceShape']);
                    if (isset($old['faceShape'])) $cat['kuro']['faceShape']=$old['faceShape'];
                }
                if ($appearanceVersion===6) continue;
                foreach (['plushFurAmount','plushFurRadius','plushFurSilver','plushFurGhost','plushFurBelly','plushFurToeColor'] as $key) {
                    if (isset($cat['kuro'])) unset($cat['kuro'][$key]);
                    if (isset($old[$key])) {
                        $cat['kuro']??=['version'=>1];
                        $cat['kuro'][$key]=$old[$key];
                    }
                }
                if ($appearanceVersion===5) continue;
                if (isset($cat['kuro'])) unset($cat['kuro']['plushFur']);
                if (isset($old['plushFur'])) {
                    $cat['kuro']??=['version'=>1];
                    $cat['kuro']['plushFur']=$old['plushFur'];
                }
                if ($appearanceVersion===4) continue;
                if ($appearanceVersion===3) {
                    foreach (['customParts2D','customParts3D'] as $key) {
                        if (isset($cat['plaza'])) unset($cat['plaza'][$key]);
                        if (isset($previousCat['plaza'][$key])) $cat['plaza'][$key]=$previousCat['plaza'][$key];
                    }
                    if (isset($cat['plaza']) && !$cat['plaza']) unset($cat['plaza']);
                    continue;
                }
                unset($cat['plaza']);
                if (isset($previousCat['plaza'])) $cat['plaza']=$previousCat['plaza'];
                if ($appearanceVersion===2) continue;
                if (!is_array($old)) continue;
                if (!isset($cat['kuro'])) continue;
                foreach (['character','eyeCatchlightStyle','tailStyle'] as $key) {
                    unset($cat['kuro'][$key]);
                    if (isset($old[$key])) $cat['kuro'][$key]=$old[$key];
                }
            }
            unset($cat);
        }
        $outfitJson=json_encode($outfit,JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR);
        if (strlen($outfitJson)>($appearanceVersion===9?PET_OUTFIT_BYTES:64000)) pets_error('云端外观容量不足。',413);
        pets_query($db,'UPDATE pet_profiles SET name=?,outfit_json=?,revision=revision+1 WHERE user_id=?',[$name,$outfitJson,$id]); return;
    }
    if ($op==='daily') {
        $day=gmdate('Y-m-d',$now+28800); $me=pets_profile($db,$id);
        if ($me['reward_day']!==$day) pets_query($db,'UPDATE pet_profiles SET coins=coins+5,reward_day=? WHERE user_id=?',[$day,$id]); return;
    }
    if ($op==='friend_request') {
        pets_error('无需添加好友，请更新客户端后直接选择猫咪互动。',409);
    }
    if (in_array($op,['friend_accept','friend_remove'],true)) {
        $target=(string)($b['target']??''); $pair=pets_pair($id,$target);
        $f=pets_query($db,'SELECT * FROM pet_friends WHERE pair_id=?',[$pair])->fetch(PDO::FETCH_ASSOC);
        if (!$f) pets_error('好友申请不存在。',404);
        if ($op==='friend_accept') {
            if ($f['recipient']!==$id || $f['status']!=='pending') pets_error('只有收到申请的人可以接受。',403);
            pets_query($db,"UPDATE pet_friends SET status='accepted' WHERE pair_id=?",[$pair]);
        } else {
            pets_query($db,'DELETE FROM pet_friends WHERE pair_id=?',[$pair]);
            pets_query($db,"UPDATE pet_sessions SET status='ended' WHERE ((sender=? AND recipient=?) OR (sender=? AND recipient=?)) AND status IN ('invited','active')",[$id,$target,$target,$id]);
        } return;
    }
    if (in_array($op,['session_accept','session_end'],true)) {
        $s=pets_query($db,'SELECT * FROM pet_sessions WHERE id=?',[(string)($b['session']??'')])->fetch(PDO::FETCH_ASSOC);
        if (!$s || !in_array($id,[$s['sender'],$s['recipient']],true)) pets_error('无法访问这个邀请。',403);
        if ($op==='session_end') {
            pets_query($db,"UPDATE pet_sessions SET status='ended' WHERE id=? AND status IN ('invited','active')",[$s['id']]); return;
        }
        if ($s['recipient']!==$id || $s['status']!=='invited') pets_error('邀请已失效或不属于你。',409);
        pets_assert_session_available($db,$s['kind'],$s['sender'],$s['recipient'],$now);
        pets_query($db,"UPDATE pet_sessions SET status='active',started_at=?,expires_at=? WHERE id=?",[$now,$now+(int)$s['duration_seconds'],$s['id']]); return;
    }
    $target=(string)($b['target']??'');
    if ($id===$target) pets_error('请选择另一只猫咪。');
    $targetExists=pets_query($db,"SELECT p.user_id FROM pet_profiles p JOIN auth_users u ON u.id=p.user_id WHERE p.user_id=? AND u.status='active'",[$target])->fetchColumn();
    if ($targetExists===false) pets_error('这只猫咪暂不可用。',404);
    if ($op==='party_join') { pet_party_join($db,$id,$target,$now); return; }
    if ($op==='water_nudge') {
        if (($b['owner'] ?? null) !== $id) pets_error('Box 账号已变化，请重新发送。',403);
        pet_water_send_nudge($db,$id,$target,$now); return;
    }
    if ($op==='gift') {
        if ((int)pets_profile($db,$id)['coins']<3) pets_error('鱼干不足，领取每日奖励或完成双人专注后再来。',409);
        pets_query($db,'UPDATE pet_profiles SET coins=coins-3 WHERE user_id=?',[$id]);
        pets_query($db,'UPDATE pet_profiles SET coins=coins+3 WHERE user_id=?',[$target]);
        pets_query($db,'INSERT INTO pet_events VALUES(?,?,?,?,?)',[auth_random_id(),$id,$target,'gift',$now]); return;
    }
    if ($op==='feed_friend_fish') {
        $giver=pets_profile($db,$id);
        if ((int)$giver['coins']<3) pets_error('鱼干不足，需要 3 条鱼干才能喂食。',409);
        $giverCare=pet_care_ensure($db,$id,$now);
        $targetCare=pet_care_ensure($db,$target,$now);
        if ((int)$targetCare['hunger']>=100) pets_error('对方的小猫已经吃饱啦。',409);
        $spent=pets_query($db,'UPDATE pet_profiles SET coins=coins-3 WHERE user_id=? AND coins>=3',[$id]);
        if ($spent->rowCount()!==1) pets_error('鱼干不足，需要 3 条鱼干才能喂食。',409);
        pets_query($db,'UPDATE pet_care SET mood=?,updated_at=? WHERE user_id=?',[
            min(100,(int)$giverCare['mood']+1),$now,$id]);
        pets_query($db,'UPDATE pet_care SET hunger=?,updated_at=? WHERE user_id=?',[
            min(100,(int)$targetCare['hunger']+10),$now,$target]);
        pet_event($db,$id,$target,'feed_friend_fish',$now); return;
    }
    if (in_array($op,['visit','focus'],true)) {
        if ($op==='visit' && (pet_party_member($db,$id) || pet_party_member($db,$target))) pets_error('有小猫正在聚会，请先回家。',409);
        $seen=pets_query($db,'SELECT last_seen_at FROM pet_presence WHERE user_id=?',[$target])->fetchColumn();
        if ($seen===false || (int)$seen<$now-30) pets_error('对方的小猫还没上线，暂时不能串门或一起专注，可以先送鱼干。',409);
        pets_assert_session_available($db,$op,$id,$target,$now);
        $duration=$op==='visit'?600:1500;
        if ($op==='visit') {
            pet_wand_cancel_practice($db,$id,$now);
            pet_wand_cancel_practice($db,$target,$now);
        }
        pets_query($db,'INSERT INTO pet_sessions(id,kind,sender,recipient,status,expires_at,duration_seconds,started_at) VALUES(?,?,?,?,?,?,?,?)',
            [auth_random_id(),$op,$id,$target,'active',$now+$duration,$duration,$now]);
        pet_event($db,$id,$target,$op==='visit'?'visit_start':'focus_start',$now); return;
    }
    if (in_array($op,['wave','highfive'],true)) {
        $active=pets_query($db,"SELECT COUNT(*) FROM pet_sessions WHERE status='active' AND ((sender=? AND recipient=?) OR (sender=? AND recipient=?))",[$id,$target,$target,$id])->fetchColumn();
        $party=pet_party_member($db,$id);
        if (!(int)$active && (!$party || (pet_party_member($db,$target)['party_id']??null) !== $party['party_id']))
            pets_error('聚会或双人专注时才能使用共同动作。');
        $recent=pets_query($db,"SELECT COUNT(*) FROM pet_events WHERE sender=? AND kind IN ('wave','highfive') AND created_at>?",[$id,$now-3])->fetchColumn();
        if ((int)$recent>0) pets_error('小猫正在做动作，稍等一下。',429);
        pets_query($db,'INSERT INTO pet_events VALUES(?,?,?,?,?)',[auth_random_id(),$id,$target,$op,$now]); return;
    }
    pets_error('不支持这个操作。');
}
