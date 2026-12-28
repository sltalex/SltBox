<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__, 2) . '/_app/bootstrap.php';
require dirname(__DIR__, 2) . '/_app/account_data.php';
require dirname(__DIR__, 2) . '/_app/pet_sketch.php';

api_run('POST', static function (PDO $db): array {
    $user = account_authenticated_user($db, 'api_clock');
    return pet_sketch_request($db, (string)$user['user_id'], api_body(131072), 'api_clock');
});
