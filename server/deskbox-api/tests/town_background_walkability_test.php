<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/account_data.php';
require dirname(__DIR__) . '/api/_app/shared_town.php';
require dirname(__DIR__) . '/api/_app/town_navigation.php';

$checks = 0;
function background_expect(bool $condition, string $message): void
{
    global $checks;
    $checks++;
    if (!$condition) throw new RuntimeException($message);
}

$pdo = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$pdo->exec("CREATE TABLE town_asset_items (asset_id TEXT PRIMARY KEY,sort_mode TEXT,navigation_json TEXT);
CREATE TABLE town_objects (object_id TEXT PRIMARY KEY,world_id TEXT,asset_id TEXT,tile_x INTEGER,tile_y INTEGER,footprint_json TEXT,layer INTEGER,deleted_at TEXT);
INSERT INTO town_asset_items VALUES ('floor','background','{\"type\":\"blocked\",\"blocked_npc\":true}'),('wall','y_sort','{\"type\":\"blocked\",\"blocked_npc\":true}');
INSERT INTO town_objects VALUES ('floor','main','floor',90,90,'{\"width\":2,\"height\":2}',6,NULL),
('wall','main','wall',90,90,'{\"width\":1,\"height\":1}',1,NULL),
('river-floor','main','floor',64,20,'{\"width\":1,\"height\":1}',6,NULL),
('forest-floor','main','floor',140,30,'{\"width\":1,\"height\":1}',6,NULL);");

$obstacles = shared_town_player_obstacles($pdo);
background_expect(count($obstacles) === 1, 'Only the wall should be a player obstacle.');
background_expect(shared_town_player_can_stand(91 * 16 + 8, 91 * 16 + 15, $obstacles), 'Players can cross the uncovered background.');
background_expect(!shared_town_player_can_stand(90 * 16 + 8, 90 * 16 + 15, $obstacles), 'The wall on top of the background still blocks players.');
background_expect(town_navigation_object_semantics($pdo, 91, 91) === null, 'Background navigation metadata must not override the terrain.');
background_expect(town_navigation_can_traverse($pdo, 91, 91)['allowed'], 'NPCs can cross a background even with old blocked navigation metadata.');
background_expect(!town_navigation_can_traverse($pdo, 90, 90)['allowed'], 'A low-layer wall must still block NPCs under a high-layer background.');
foreach ([[64, 20], [140, 30]] as [$x, $y]) {
    background_expect(!shared_town_player_can_stand($x * 16 + 8, $y * 16 + 15, $obstacles), 'A background must not bypass fixed terrain collision for players.');
    background_expect(!town_navigation_can_traverse($pdo, $x, $y)['allowed'], 'A background must not bypass fixed terrain collision for NPCs.');
}

// A server awaiting the sort-mode migration must retain its existing collision behavior.
$legacy = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
$legacy->exec("CREATE TABLE town_asset_items (asset_id TEXT PRIMARY KEY,navigation_json TEXT);
CREATE TABLE town_objects (object_id TEXT PRIMARY KEY,world_id TEXT,asset_id TEXT,tile_x INTEGER,tile_y INTEGER,footprint_json TEXT,layer INTEGER,deleted_at TEXT);
INSERT INTO town_asset_items VALUES ('wall','{\"type\":\"blocked\"}');
INSERT INTO town_objects VALUES ('wall','main','wall',90,90,'{\"width\":1,\"height\":1}',1,NULL);");
background_expect(count(shared_town_player_obstacles($legacy)) === 1, 'Older schemas must keep solid obstacles.');
background_expect(town_navigation_object_semantics($legacy, 90, 90)['type'] === 'blocked', 'Older navigation schemas remain supported.');

echo "town_background_walkability_test: {$checks} checks ok\n";
