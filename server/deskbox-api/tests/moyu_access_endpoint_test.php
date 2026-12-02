<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/account_data.php';

$checks = 0;
function moyu_access_expect(bool $condition, string $message): void
{
    global $checks;
    $checks++;
    if (!$condition) { throw new RuntimeException($message); }
}

function moyu_access_request(string $base, string $method, ?string $token = null, ?array $body = null): array
{
    $headers = ['Accept: application/json', 'Connection: close'];
    if ($token !== null) { $headers[] = 'Authorization: Bearer ' . $token; }
    if ($body !== null) { $headers[] = 'Content-Type: application/json'; }
    $options = ['method' => $method, 'header' => implode("\r\n", $headers), 'ignore_errors' => true, 'timeout' => 8];
    if ($body !== null) { $options['content'] = json_encode($body, JSON_THROW_ON_ERROR); }
    $content = @file_get_contents($base . '/api/v1/moyu/state.php', false, stream_context_create(['http' => $options]));
    if ($content === false) { throw new RuntimeException('Local MoYu endpoint did not respond.'); }
    preg_match('/\s(\d{3})\s/', $http_response_header[0] ?? '', $match);
    return [(int)($match[1] ?? 0), json_decode($content, true, 32, JSON_THROW_ON_ERROR)];
}

$root = dirname(__DIR__);
$sandbox = sys_get_temp_dir() . '/deskbox-moyu-access-' . bin2hex(random_bytes(8));
$server = null;
$pdo = null;
try {
    foreach (['api/_app/bootstrap.php', 'api/_app/auth.php', 'api/_app/account_data.php', 'api/_app/moyu.php',
        'api/_app/shared_town.php', 'api/_app/town_assets.php', 'api/_app/town_asset_footprints.php', 'api/_app/town_player_positions.php',
        'api/v1/moyu/state.php'] as $relative) {
        $destination = $sandbox . '/' . $relative;
        if (!is_dir(dirname($destination))) { mkdir(dirname($destination), 0777, true); }
        if (!copy($root . '/' . $relative, $destination)) { throw new RuntimeException('Unable to stage endpoint sandbox.'); }
    }
    $database = $sandbox . '/test.sqlite';
    $pdo = new PDO('sqlite:' . $database, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $pdo->exec('PRAGMA foreign_keys = ON');
    $pdo->exec(file_get_contents(__DIR__ . '/schema.sqlite.sql'));
    $pdo->exec('CREATE TABLE town_graylist (user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE);
        CREATE TABLE moyu_ponds (user_id TEXT PRIMARY KEY REFERENCES auth_users(id) ON DELETE CASCADE, version INT, snapshot TEXT);
        CREATE TABLE moyu_pond_operations (user_id TEXT REFERENCES moyu_ponds(user_id) ON DELETE CASCADE,
            operation_id TEXT, snapshot_hash TEXT, PRIMARY KEY(user_id, operation_id));');
    $clock = static fn(): DateTimeImmutable => api_clock();
    $tester = auth_register($pdo, 'moyu_test_user', 'secret1', 'test-device', '127.0.0.1', $clock);
    $ordinary = auth_register($pdo, 'moyu_other_user', 'secret1', 'other-device', '127.0.0.2', $clock);
    $testerId = $tester['user']['id'];
    $testerToken = $tester['session']['access_token'];
    $ordinaryToken = $ordinary['session']['access_token'];
    $pdo->prepare('INSERT INTO town_graylist VALUES (?)')->execute([$testerId]);
    file_put_contents($sandbox . '/api/_config.local.php', '<?php return ' . var_export([
        'dsn' => 'sqlite:' . $database, 'username' => null, 'password' => null,
    ], true) . ';');
    $listener = stream_socket_server('tcp://127.0.0.1:0', $errorCode, $errorMessage);
    if ($listener === false) { throw new RuntimeException('Unable to allocate local port.'); }
    $address = stream_socket_get_name($listener, false);
    fclose($listener);
    $server = proc_open([PHP_BINARY, '-S', $address, '-t', $sandbox], [0 => ['pipe', 'r'],
        1 => ['file', $sandbox . '/server.log', 'a'], 2 => ['file', $sandbox . '/server.log', 'a']], $pipes);
    if (!is_resource($server)) { throw new RuntimeException('Unable to start local endpoint test server.'); }
    fclose($pipes[0]);
    $ready = false;
    for ($attempt = 0; $attempt < 30; $attempt++) {
        $connection = @stream_socket_client('tcp://' . $address, $errorCode, $errorMessage, 0.1);
        if ($connection !== false) { fclose($connection); $ready = true; break; }
        usleep(100000);
    }
    if (!$ready) { throw new RuntimeException('Local endpoint server did not start.'); }
    $base = 'http://' . $address;
    $state = json_decode(file_get_contents(dirname($root, 2) . '/src/DeskBox/Assets/MoYu/default-state.json'), false, 16, JSON_THROW_ON_ERROR);
    $save = ['operation_id' => str_repeat('1', 32), 'state' => $state];

    [$status, $response] = moyu_access_request($base, 'GET');
    moyu_access_expect($status === 401 && $response['code'] === 'invalid_session', 'Anonymous reads require authentication.');
    [$status] = moyu_access_request($base, 'POST', $testerToken, []);
    moyu_access_expect($status === 405, 'Unsupported methods remain rejected.');
    foreach (['GET', 'PUT'] as $method) {
        [$status, $response] = moyu_access_request($base, $method, $ordinaryToken, $method === 'PUT' ? $save : null);
        moyu_access_expect($status === 403 && $response['code'] === 'town_not_open', "Ordinary account cannot {$method} pond state.");
    }
    moyu_access_expect((int)$pdo->query('SELECT COUNT(*) FROM moyu_ponds')->fetchColumn() === 0, 'Denied writes create no pond.');
    [$status, $response] = moyu_access_request($base, 'GET', $testerToken);
    moyu_access_expect($status === 200 && $response['version'] === 0, 'Town tester can read the empty pond.');
    [$status, $response] = moyu_access_request($base, 'PUT', $testerToken, $save);
    moyu_access_expect($status === 200 && $response['version'] === 1, 'Town tester can save the pond.');
    [$status, $response] = moyu_access_request($base, 'GET', $testerToken);
    moyu_access_expect($status === 200 && $response['version'] === 1 && $response['state']['schema'] === 1,
        'Authorized read returns the saved pond.');
    $saved = $pdo->query('SELECT snapshot FROM moyu_ponds')->fetchColumn();
    $pdo->prepare('DELETE FROM town_graylist WHERE user_id=?')->execute([$testerId]);
    foreach (['GET', 'PUT'] as $method) {
        [$status, $response] = moyu_access_request($base, $method, $testerToken, $method === 'PUT' ? $save : null);
        moyu_access_expect($status === 403 && $response['code'] === 'town_not_open', "Revoking town access blocks {$method} immediately.");
    }
    moyu_access_expect($pdo->query('SELECT snapshot FROM moyu_ponds')->fetchColumn() === $saved,
        'Revocation preserves the previous saved pond.');
    $pdo->exec('DROP TABLE town_graylist');
    [$status, $response] = moyu_access_request($base, 'GET', $testerToken);
    moyu_access_expect($status === 403 && $response['code'] === 'town_not_open', 'Missing graylist fails closed.');
    echo "moyu_access_endpoint_test: OK ({$checks} checks)\n";
} finally {
    if (is_resource($server)) { proc_terminate($server); proc_close($server); }
    $pdo = null;
    if (is_dir($sandbox)) {
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($sandbox, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST) as $entry) {
            if ($entry->isDir()) { rmdir($entry->getPathname()); } else { unlink($entry->getPathname()); }
        }
        rmdir($sandbox);
    }
}
