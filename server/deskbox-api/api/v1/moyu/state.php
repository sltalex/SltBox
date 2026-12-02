<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__, 2) . '/_app/bootstrap.php';
require dirname(__DIR__, 2) . '/_app/account_data.php';
require dirname(__DIR__, 2) . '/_app/moyu.php';
require dirname(__DIR__, 2) . '/_app/shared_town.php';

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if (!in_array($method, ['GET', 'PUT'], true)) {
    header('Allow: GET, PUT');
    api_json(['code' => 'method_not_allowed', 'message' => 'Method not allowed.'], 405);
}
api_run($method, static function (PDO $pdo) use ($method): array {
    $actor = account_authenticated_user($pdo, 'api_clock');
    $owner = (string)$actor['user_id'];
    shared_town_require_access($pdo, $owner);
    return $method === 'GET'
        ? moyu_read($pdo, $owner)
        : moyu_write($pdo, $owner, api_body(MOYU_MAX_BYTES + 128, false, MOYU_MAX_BYTES + 128));
});
