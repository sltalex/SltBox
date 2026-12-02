<?php
declare(strict_types=1);
define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/account_data.php';
require dirname(__DIR__) . '/api/_app/aquarium.php';
require dirname(__DIR__) . '/api/_app/fruit.php';

function fruit_check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->exec(file_get_contents(__DIR__ . '/schema.sqlite.sql'));
$clock = static fn(): DateTimeImmutable => new DateTimeImmutable('2026-10-22T10:00:00Z');
$member = auth_register($pdo, 'fruit_tester', 'secret1', 'test-device', '127.0.0.1', $clock);
$user = $member['user']['id'];
fruit_ensure_schema($pdo);
$catalog = fruit_catalog_read($pdo);
fruit_check(count($catalog['items']) === 112, 'The deduplicated fruit manifest seeds all 112 fruits.');
fruit_check(count(array_unique(array_column($catalog['items'], 'id'))) === 112, 'Fruit IDs are unique.');
$clientManifest = json_decode((string)file_get_contents(dirname(__DIR__, 3) . '/src/DeskBox/Assets/Tree/fruits-manifest.json'), true, 512, JSON_THROW_ON_ERROR);
$clientAssetFiles = [];
foreach ($clientManifest['items'] as $clientItem) {
    $clientAssetFiles[$clientItem['id']] = basename($clientItem['assetFile']);
}
$serverManifest = json_decode((string)file_get_contents(FRUIT_MANIFEST_PATH), true, 512, JSON_THROW_ON_ERROR);
foreach ($serverManifest['items'] as $serverItem) {
    fruit_check(isset($clientAssetFiles[$serverItem['id']]) && $serverItem['assetFile'] === $clientAssetFiles[$serverItem['id']],
        'Every server PNG mapping exactly matches the client manifest for the same fruit ID.');
}
$assetFiles = [];
foreach ($catalog['items'] as $catalogItem) {
    $assetFile = fruit_web_asset_file((string)$catalogItem['id']);
    fruit_check(is_string($assetFile) && preg_match('/\Afruit_r[0-9]{2}_c[0-9]{2}\.png\z/D', $assetFile) === 1,
        'Each catalogue fruit has a safe individual web PNG mapping.');
    fruit_check(!isset($assetFiles[$assetFile]), 'Each web PNG mapping belongs to only one catalogue fruit.');
    $assetFiles[$assetFile] = true;
    fruit_check(is_file(dirname(__DIR__, 3) . '/src/DeskBox/Assets/Tree/Fruits/Source/' . $assetFile),
        'Each web PNG mapping points to a checked-in client source asset.');
    fruit_check($assetFile === $clientAssetFiles[$catalogItem['id']],
        'The web catalogue resolves the exact PNG paired with its client fruit ID.');
    fruit_check(fruit_web_asset_url((string)$catalogItem['id']) === '/assets/fruits/' . rawurlencode($assetFile),
        'Web PNG URLs are emitted from the dedicated public asset directory.');
}
fruit_check(count($assetFiles) === 112, 'All 112 fruit catalogue entries map to distinct web PNGs.');
$adminPost = ['fruit_id'=>'apple','fruit_name'=>'苹果','category'=>'常见水果',
    'probability'=>'2.5000','min_price'=>'15','max_price'=>'20','enabled'=>'1'];
fruit_admin_update($pdo,$adminPost,$clock());
fruit_admin_update($pdo,$adminPost,$clock());
$saved = $pdo->query("SELECT probability,min_price,max_price FROM fruit_catalog WHERE id='apple'")->fetch(PDO::FETCH_ASSOC);
fruit_check((float)$saved['probability'] === 2.5 && (int)$saved['min_price'] === 15 && (int)$saved['max_price'] === 20,
    'Fruit catalog save and unchanged retry both succeed.');
$pdo->exec("UPDATE fruit_catalog SET enabled=0 WHERE id<>'apple'");
try {
    $disabledPost = $adminPost;
    unset($disabledPost['enabled']);
    fruit_admin_update($pdo,$disabledPost,$clock());
    throw new RuntimeException('Disabling the last weighted fruit should fail.');
} catch (ApiError $error) {
    fruit_check($error->apiCode === 'invalid_probability', 'The last positive weight is rejected.');
}
fruit_check((int)$pdo->query("SELECT enabled FROM fruit_catalog WHERE id='apple'")->fetchColumn() === 1,
    'A rejected catalog save rolls back the enabled flag.');
$apple = $pdo->query("SELECT * FROM fruit_catalog WHERE id='apple'")->fetch(PDO::FETCH_ASSOC);
$price = fruit_daily_price($pdo, $apple, '2026-10-22');
fruit_check($price >= 15 && $price <= 20 && $price === fruit_daily_price($pdo, $apple, '2026-10-22'),
    'One stable daily price stays within its configured range.');
$pdo->exec("UPDATE fruit_catalog SET enabled=0 WHERE id<>'apple'");
$spawned=fruit_record_spawn($pdo, $user, 2, $clock(), true);
fruit_check((int)$pdo->query('SELECT COUNT(*) FROM user_fruit_pending')->fetchColumn() === $spawned && $spawned>=2 && $spawned<=10,
    'Mature fruit receives a type but does not enter the backpack.');
fruit_check((int)$pdo->query('SELECT COUNT(*) FROM user_fruit_inventory')->fetchColumn() === 0,
    'Unharvested fruit is absent from inventory.');
fruit_record_harvest($pdo, $user, 1, $clock());
fruit_check((int)$pdo->query('SELECT quantity FROM user_fruit_inventory')->fetchColumn() === 1,
    'Harvest moves one typed fruit into inventory.');
fruit_check((int)$pdo->query('SELECT COUNT(*) FROM user_fruit_discoveries')->fetchColumn() === 1,
    'Harvest permanently discovers the fruit.');
fruit_record_harvest($pdo, $user, 10, $clock());
fruit_check((int)$pdo->query('SELECT quantity FROM user_fruit_inventory')->fetchColumn() === $spawned,
    'Legacy fruit without a new pending type is not migrated.');
$pdo->prepare("INSERT INTO aquarium_profiles (user_id,initialized,coins,scene_version,scene_json,created_at,updated_at) VALUES (?,1,100,0,'[]',?,?)")
    ->execute([$user, auth_sql_time($clock()), auth_sql_time($clock())]);
$sale = ['fruit_id'=>'apple', 'quantity'=>1, 'operation_id'=>'fruit-sale-test-0001'];
$result = fruit_sell($pdo, $user, $sale, $clock);
fruit_check($result['total'] === $price && !$result['duplicate'], 'Fruit sale uses the saved daily price.');
fruit_check(fruit_sell($pdo, $user, $sale, $clock)['duplicate'], 'Fruit sale retry is idempotent.');
fruit_check((int)$pdo->query('SELECT quantity FROM user_fruit_inventory')->fetchColumn() === $spawned-1,
    'A duplicate sale does not debit inventory twice.');
fruit_check((int)$pdo->query('SELECT COUNT(*) FROM user_fruit_discoveries')->fetchColumn() === 1,
    'Selling fruit does not darken its encyclopedia entry.');
fruit_check((int)$pdo->query("SELECT COUNT(*) FROM aquarium_wallet_entries WHERE reason='fruit_atlas_sale'")->fetchColumn() === 1,
    'Typed fruit sale records a wallet entry.');
$walletState = aquarium_read_state($pdo, $user);
fruit_check($walletState['coins'] === 100 + $price && $walletState['wallet'][0]['delta'] === $price,
    'The shared wallet state reports the credited proceeds exactly once.');
fruit_check((int)$pdo->query("SELECT sale_sequence FROM fruit_sale_operations WHERE operation_id='fruit-sale-test-0001'")->fetchColumn() === 1,
    'A sale receives a per-user monotonic sequence for same-second ordering.');
$saleInsert = $pdo->prepare('INSERT INTO fruit_sale_operations (user_id,operation_id,fruit_id,quantity,unit_price,total,created_at) VALUES (?,?,?,?,?,?,?)');
for ($i = 1; $i <= 8; $i++) {
    $saleInsert->execute([$user, sprintf('history-sale-%08d', $i), 'apple', 1, 20 + $i, 20 + $i, auth_sql_time($clock()->modify("+{$i} seconds"))]);
}
$state = fruit_state_read($pdo, $user);
fruit_check(isset($state['sale_history']['apple']) && count($state['sale_history']['apple']) === 7,
    'Fruit state returns only the seven latest sale prices for each fruit.');
fruit_check(array_column($state['sale_history']['apple'], 'price') === [28, 27, 26, 25, 24, 23, 22],
    'Fruit sale history is ordered from newest to oldest by unit price.');
$other = auth_register($pdo, 'legacy_fruit', 'secret2', 'other-device', '127.0.0.2', $clock)['user']['id'];
fruit_prepare_legacy($pdo,$other,2,$clock());
fruit_record_spawn($pdo,$other,1,$clock());
fruit_record_harvest($pdo,$other,2,$clock());
fruit_check((int)$pdo->query("SELECT remaining FROM user_fruit_legacy WHERE user_id='$other'")->fetchColumn() === 0,
    'The first two harvested fruits remain legacy fruit.');
fruit_check((int)$pdo->query("SELECT COUNT(*) FROM user_fruit_inventory WHERE user_id='$other'")->fetchColumn() === 0,
    'Existing pre-atlas fruit does not light up the new encyclopedia.');
fruit_record_harvest($pdo,$other,1,$clock());
fruit_check((int)$pdo->query("SELECT quantity FROM user_fruit_inventory WHERE user_id='$other'")->fetchColumn() === 1,
    'A later new fruit is discovered only after old fruit is consumed.');
$typed = auth_register($pdo, 'typed_fruit', 'secret3', 'typed-device', '127.0.0.3', $clock)['user']['id'];
$pdo->exec("UPDATE fruit_catalog SET enabled=0 WHERE id<>'apple'");
$newGrowth = tree_apply_progress($pdo,$typed,[
    'operation_id'=>'typed-growth-000001','device_id'=>'typed-device','day'=>'2026-10-22',
    'energy_delta'=>147000,'day_growth_delta'=>147000,'fruit_delta'=>1,'harvested_delta'=>0,'typed_fruit'=>true,
],$clock);
$onTree=fruit_on_tree($pdo,$typed);
fruit_check($newGrowth['state']['fruit_inventory']===count($onTree) && count($onTree)>=1 && count($onTree)<=5 && $onTree[0]['fruit_id']==='apple',
    'New mature energy assigns the enabled fruit to the tree.');
$pickRequest=['operation_id'=>'typed-pick-0000001','pending_id'=>$onTree[0]['id']];
$picked=fruit_pick($pdo,$typed,$pickRequest,$clock);
fruit_check($picked['fruit_id']==='apple' && $picked['quantity']===count($onTree),
    'Clicking the apple credits exactly all on-tree apples without a new roll.');
fruit_check(fruit_pick($pdo,$typed,$pickRequest,$clock)['duplicate'],
    'Retrying the same pick does not grant more fruit.');
try {
    fruit_pick($pdo,$typed,['operation_id'=>'typed-pick-0000001','pending_id'=>$onTree[0]['id']+1],$clock);
    throw new RuntimeException('Reused operation id should reject another tree fruit.');
} catch (ApiError $error) {
    fruit_check($error->apiCode==='operation_conflict','A retry cannot target another fruit.');
}
fruit_check((int)$pdo->query("SELECT quantity FROM user_fruit_inventory WHERE user_id='$typed'")->fetchColumn()===$picked['quantity'],
    'The typed backpack contains only the picked quantity.');
echo "fruit_service_test: ok\n";
