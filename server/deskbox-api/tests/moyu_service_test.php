<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/moyu.php';

function check_moyu(bool $condition, string $message): void
{
    if (!$condition) { throw new RuntimeException($message); }
}

$db = new PDO('sqlite::memory:', options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$db->exec("PRAGMA foreign_keys = ON;
    CREATE TABLE auth_users (id TEXT PRIMARY KEY);
    CREATE TABLE moyu_ponds (user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE, version INT, snapshot TEXT);
    CREATE TABLE moyu_pond_operations (user_id TEXT REFERENCES moyu_ponds(user_id) ON DELETE CASCADE,
      operation_id TEXT, snapshot_hash TEXT, PRIMARY KEY(user_id, operation_id));
    INSERT INTO auth_users VALUES ('alice'), ('bob');");
$path = dirname(__DIR__, 3) . '/src/DeskBox/Assets/MoYu/default-state.json';
$first = json_decode(file_get_contents($path), false, 16, JSON_THROW_ON_ERROR);
$first->pond->fish = array_slice($first->pond->fish, 0, 2);
$second = json_decode(json_encode($first, JSON_THROW_ON_ERROR), false, 16, JSON_THROW_ON_ERROR);
$released = array_pop($second->pond->fish);
$second->pond->settings->weather = 'rain';
$second->pond->daily->eaten = (object)['2026-12-01' => 8];
$second->memorial[] = (object)['name' => $released->name, 'palette' => $released->palette, 'temper' => $released->temper,
    'marks' => false, 'days' => null, 'eaten' => 8, 'at' => 1796053216942];
$op1 = ['operation_id' => str_repeat('1', 32), 'state' => $first];
$op2 = ['operation_id' => str_repeat('2', 32), 'state' => $second];

check_moyu(moyu_read($db, 'alice')['state'] === null, 'A new account has no remote snapshot.');
check_moyu(moyu_write($db, 'alice', $op1)['version'] === 1, 'First successful save starts at version one.');
check_moyu(moyu_write($db, 'alice', $op2)['version'] === 2, 'The later save replaces the whole snapshot.');
$retry = moyu_write($db, 'alice', $op1);
check_moyu($retry['version'] === 2 && count($retry['state']->pond->fish) === 1
    && $retry['state']->memorial[0]->name === $released->name
    && $retry['state']->pond->daily->eaten->{'2026-12-01'} === 8,
    'Retrying an older operation must not resurrect a released fish or lose feeding records.');
check_moyu(moyu_read($db, 'bob')['version'] === 0, 'The newest version and snapshot are scoped to the signed-in account.');
check_moyu(moyu_write($db, 'bob', $op1)['version'] === 1, 'Operation IDs are scoped to their owner.');
try {
    moyu_write($db, 'alice', ['operation_id' => $op1['operation_id'], 'state' => $second]);
    throw new RuntimeException('Reused operation IDs cannot write different snapshots.');
} catch (ApiError $e) { check_moyu($e->httpStatus === 409, 'Changed operation payload was rejected.'); }
$second->pond->settings->quality = 'eco';
try {
    moyu_write($db, 'alice', ['operation_id' => str_repeat('3', 32), 'state' => $second]);
    throw new RuntimeException('Device settings cannot be uploaded.');
} catch (ApiError $e) { check_moyu($e->httpStatus === 422, 'Device setting was rejected.'); }
check_moyu(moyu_read($db, 'alice')['version'] === 2, 'Rejected saves do not advance the snapshot.');

$expanded = json_decode(json_encode($first, JSON_THROW_ON_ERROR), false, 16, JSON_THROW_ON_ERROR);
$expanded->pond->fish[0]->palette = 15;
$expanded->pond->settings->turtleNames = true;
$expanded->pond->settings->followDate = false;
$expanded->pond->settings->turtleCollection = [(object)['id' => 'turtle-1', 'variant' => 3, 'name' => '小荷', 'size' => 1.2]];
$upgraded = ['operation_id' => str_repeat('4', 32), 'pond_format' => 2, 'state' => $expanded];
check_moyu(moyu_write($db, 'alice', $upgraded)['version'] === 3, 'The expanded collection saves.');
check_moyu(moyu_write($db, 'alice', $op1)['version'] === 3, 'An already acknowledged legacy operation can still be replayed.');
try {
    moyu_write($db, 'alice', ['operation_id' => str_repeat('5', 32), 'state' => $first]);
    throw new RuntimeException('An older client cannot erase an upgraded collection.');
} catch (ApiError $e) { check_moyu($e->httpStatus === 409 && $e->apiCode === 'pond_upgrade_required', 'Legacy save was refused.'); }
$complete = moyu_read($db, 'alice');
check_moyu($complete['version'] === 3 && $complete['state']->pond->fish[0]->palette === 15
    && $complete['state']->pond->settings->turtleCollection[0]->name === '小荷', 'The expanded collection survives the legacy save.');
$expanded->pond->settings->turtleCollection[] = $expanded->pond->settings->turtleCollection[0];
try {
    moyu_write($db, 'alice', ['operation_id' => str_repeat('6', 32), 'pond_format' => 2, 'state' => $expanded]);
    throw new RuntimeException('Duplicate turtle IDs must be rejected.');
} catch (ApiError $e) { check_moyu($e->httpStatus === 422, 'Duplicate turtles were refused.'); }
check_moyu(moyu_write($db, 'alice', ['operation_id' => str_repeat('7', 32), 'pond_format' => 2, 'state' => $first])['version'] === 4,
    'An updated client can intentionally restore a legacy backup.');
echo "moyu_service_test: OK\n";
