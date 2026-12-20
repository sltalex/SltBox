<?php
declare(strict_types=1);
define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__, 2) . '/_app/bootstrap.php';
require dirname(__DIR__, 2) . '/_app/account_data.php';
require dirname(__DIR__, 2) . '/_app/pets.php';

api_run('POST', static function (PDO $pdo): array {
    $clock = api_clock();
    $user = account_authenticated_user($pdo, 'api_clock');
    return pet_wand_request($pdo, (string)$user['user_id'], api_body(4096, false, 4096), (int)$clock->format('Uv'));
});
