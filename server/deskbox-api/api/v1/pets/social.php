<?php
declare(strict_types=1);
define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__, 2) . '/_app/bootstrap.php';
require dirname(__DIR__, 2) . '/_app/account_data.php';
require dirname(__DIR__, 2) . '/_app/pets.php';
api_run('POST', static function (PDO $pdo): array {
    $user = account_authenticated_user($pdo, 'api_clock');
    $limit = PET_OUTFIT_BYTES + 65536;
    return pets_request($pdo, (string)$user['user_id'], api_body($limit, false, $limit), api_clock()->getTimestamp());
});
