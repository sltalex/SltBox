<?php
declare(strict_types=1);

define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/pet_sketch.php';

function check_sketch(bool $passed, string $name): void
{
    if (!$passed) throw new RuntimeException($name);
}

function sketch_test_db(string $file): PDO
{
    $db = new PDO('sqlite:' . $file, options: [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    return $db;
}

function sketch_denied(callable $action, int $status = 409): void
{
    try { $action(); }
    catch (ApiError $error) {
        check_sketch($error->httpStatus === $status, $error->getMessage());
        return;
    }
    throw new RuntimeException('The action should have been refused.');
}

if (($argv[1] ?? '') === 'race') {
    $db = sketch_test_db($argv[2]);
    $now = new DateTimeImmutable('2026-12-28T11:00:01+08:00');
    while (!is_file($argv[2] . '.start')) usleep(10000);
    try {
        pet_sketch_request($db, $argv[3], ['action'=>'claim', 'operation_id'=>str_repeat('7',32), 'day'=>'2026-12-28', 'turn'=>1], static fn() => $now);
        echo 'claimed';
    } catch (ApiError $error) {
        if ($error->httpStatus !== 409) throw $error;
        echo 'busy';
    }
    exit;
}

$file = tempnam(sys_get_temp_dir(), 'deskbox-sketch-');
try {
    $db = sketch_test_db($file);
    $db->exec("CREATE TABLE auth_users (id TEXT PRIMARY KEY, username TEXT); CREATE TABLE pet_profiles (user_id TEXT PRIMARY KEY, name TEXT)");
    $migration = file_get_contents(dirname(__DIR__) . '/database/078_seven_paws_sketch_relay.sql');
    $sqlite = preg_replace('/ CHARACTER SET ascii COLLATE ascii_bin| UNSIGNED| ENGINE=InnoDB DEFAULT CHARSET=utf8mb4|^    KEY [^\r\n]+\R/m', '', $migration);
    $db->exec(str_replace('UNIQUE KEY ix_pet_sketch_painter', 'UNIQUE', $sqlite));
    $db->exec('ALTER TABLE pet_sketch_days ADD drawing_turns INTEGER NOT NULL DEFAULT 5');
    $db->exec('CREATE TABLE pet_sketch_settings (id INTEGER PRIMARY KEY,drawing_turns INTEGER NOT NULL); INSERT INTO pet_sketch_settings VALUES(1,5)');
    $db->exec('ALTER TABLE pet_sketch_days ADD COLUMN draft_json TEXT');
    $db->exec('ALTER TABLE pet_sketch_days ADD COLUMN draft_version INTEGER NOT NULL DEFAULT 0');
    foreach (range(1,9) as $i) pet_sketch_query($db, 'INSERT INTO auth_users VALUES (?,?)', ["cat$i", "小猫$i"]);
    $db->exec("INSERT INTO pet_profiles VALUES ('cat9','首棒猫')");
    $now = new DateTimeImmutable('2026-12-27T10:59:59+08:00');
    $day = '2026-12-27';
    $clock = static function () use (&$now): DateTimeImmutable { return $now; };
    $send = static fn($user,$body) => pet_sketch_request($db,$user,$body,$clock);
    $seq = 0;
    $op = static function ($action,$turn,$extra=[]) use (&$seq,&$day): array {
        return ['action'=>$action,'day'=>$day,'turn'=>$turn,'operation_id'=>sprintf('%032x',++$seq)] + $extra;
    };
    check_sketch($send('cat1',['action'=>'notice'])['day'] === '2026-12-26', 'Before 11 uses the previous puzzle.');
    $now = $now->modify('+1 second');
    $notice = $send('cat1',['action'=>'notice']);
    check_sketch($notice['day'] === $day && !isset($notice['word'], $notice['reference']), '11 opens a new puzzle and notice carries no drawing or answer.');
    $first = $send('cat9',$op('claim',1));
    check_sketch($first['held_until']-$first['server_time'] === 120 && isset($first['word']), 'First turn private word and two-minute lease.');
    sketch_denied(fn() => $send('cat1',$op('claim',1)));
    check_sketch(!isset($send('cat1',['action'=>'state'])['word']), 'Observers cannot see the word.');
    check_sketch($send('cat9',['action'=>'state'])['lease'] === $first['lease'], 'Reopening keeps the same lease.');
    $ink = [[0,1,[200,300,500,300]],[-1,0,[500,300]]];
    $draft = ['action'=>'draft','day'=>$day,'turn'=>1,'lease'=>$first['lease'],'draft_version'=>0,'strokes'=>$ink];
    sketch_denied(fn() => $send('cat1',$draft));
    check_sketch($send('cat9',$draft) === ['draft_version'=>1,'saved'=>true], 'The holder can save a draft.');
    check_sketch($send('cat9',$draft) === ['draft_version'=>1,'saved'=>false], 'An older draft cannot overwrite a newer one.');
    check_sketch(!isset($send('cat1',['action'=>'state'])['draft']), 'The unpublished drawing is private.');
    $now = $now->modify('+120 seconds');
    check_sketch(!$send('cat1',['action'=>'state'])['can_claim'], 'Another player cannot claim during automatic submission.');
    sketch_denied(fn() => $send('cat9',$op('publish',1,['lease'=>$first['lease'],'strokes'=>$ink])));
    $now = $now->modify('+2 seconds');
    sketch_denied(fn() => $send('cat1',$op('claim',1)));
    check_sketch($send('cat1',['action'=>'state'])['turn'] === 2, 'A stale claim commits automatic submission before rejecting the old turn.');
    for ($turn=2; $turn<=5; $turn++) {
        $user = "cat$turn";
        $claim = $send($user,$op('claim',$turn));
        check_sketch(!isset($claim['word']) && $claim['reference'] === $ink, 'Each artist receives only the intended reference.');
        if ($turn === 2) sketch_denied(fn() => $send($user,$op('publish',$turn,['lease'=>$claim['lease'],'strokes'=>[[0,1,[1001,0]]]])), 422);
        $published = $op('publish',$turn,['lease'=>$claim['lease'],'strokes'=>$ink]);
        check_sketch($send($user,$published)['turn'] === $turn+1, 'Publish advances one turn.');
        check_sketch($send($user,$published)['turn'] === $turn+1, 'Replay does not advance twice.');
        sketch_denied(fn() => $send($user,$op('claim',$turn+1)));
    }
    sketch_denied(fn() => $send('cat9',$op('claim',6)));
    $guess = $send('cat6',$op('claim',6));
    check_sketch(!isset($guess['word']) && $guess['letters'] === mb_strlen($first['word']) && $guess['reference'] === $ink, 'Guesser receives word length and fifth drawing only.');
    $wrong = $op('guess',6,['lease'=>$guess['lease'],'guess'=>'猜错的答案']);
    check_sketch($send('cat6',$wrong)['remaining'] === 2 && $send('cat6',$wrong)['remaining'] === 2, 'A retried guess only consumes one attempt.');
    $send('cat6',$op('guess',6,['lease'=>$guess['lease'],'guess'=>'另一个答案']));
    check_sketch($send('cat6',$op('guess',6,['lease'=>$guess['lease'],'guess'=>'还没猜到']))['outcome'] === 'exhausted', 'Three misses release the turn.');
    sketch_denied(fn() => $send('cat6',$op('claim',6)));
    $send('cat7',$op('claim',6));
    $now = $now->modify('+122 seconds');
    sketch_denied(fn() => $send('cat7',$op('claim',6)));
    $guess = $send('cat8',$op('claim',6));
    $answer = ['action'=>'draft','day'=>$day,'turn'=>6,'lease'=>$guess['lease'],'draft_version'=>0,'guess'=>'　'.$first['word'].' '];
    check_sketch($send('cat8',$answer)['saved'], 'A typed answer can be saved for automatic submission.');
    $now = $now->modify('+122 seconds');
    $result = $send('cat8',['action'=>'state']);
    check_sketch($result['turn'] === 7 && $result['score'] === 1 && count($result['gallery']) === 5 && $result['gallery'][0]['name'] === '首棒猫', 'A correct timed-out answer reveals the drawings and awards one point.');
    foreach (range(1,9) as $i) check_sketch($send("cat$i",['action'=>'state'])['score'] === (in_array($i,[2,3,4,5,8,9],true) ? 1 : 0), 'Only the six finishers score.');
    $lastMonth = $send('cat1',['action'=>'podium','month'=>'2026-11']);
    check_sketch($lastMonth['leaders'] === [], 'Other months have independent rankings.');
    $podium = $send('cat1',['action'=>'podium']);
    check_sketch($podium['month'] === '2026-12' && array_column($podium['leaders'],'rank') === [1,2,3] && array_column($podium['leaders'],'score') === [1,1,1], 'The podium shows three ranks based on completed relays.');

    $jobs = [];
    foreach (['cat1','cat2'] as $user) {
        $process = proc_open([PHP_BINARY, __FILE__, 'race', $file, $user], [1=>['pipe','w'],2=>['pipe','w']], $pipes);
        check_sketch(is_resource($process), 'Start a competing claimant.');
        $jobs[] = [$process,$pipes];
    }
    touch($file . '.start');
    $claims = [];
    foreach ($jobs as [$process,$pipes]) {
        $claims[] = stream_get_contents($pipes[1]);
        $errors = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]);
        check_sketch(proc_close($process) === 0, $errors);
    }
    sort($claims);
    check_sketch($claims === ['busy','claimed'], 'Two concurrent claims of a new puzzle have just one winner.');

    $day = '2026-12-31';
    $now = new DateTimeImmutable('2027-01-01T10:59:10+08:00');
    for ($turn = 1; $turn <= 5; $turn++) {
        $artist = "cat$turn";
        $claim = $send($artist, $op('claim', $turn));
        if ($turn === 1) $word = $claim['word'];
        $send($artist, $op('publish', $turn, ['lease'=>$claim['lease'], 'strokes'=>$ink]));
    }
    $guess = $send('cat8', $op('claim', 6));
    check_sketch($send('cat8', ['action'=>'draft','day'=>$day,'turn'=>6,'lease'=>$guess['lease'],'draft_version'=>0,'guess'=>$word])['saved'], 'The last answer is saved before the daily cutoff.');
    $now = new DateTimeImmutable('2027-01-01T11:00:00+08:00');
    $december = $send('cat8', ['action'=>'podium','month'=>'2026-12']);
    check_sketch(array_column($december['leaders'],'score') === [2,2,2], 'A guess expiring at rollover earns points in the puzzle month.');
    check_sketch($send('cat8', ['action'=>'state'])['day'] === '2027-01-01', 'Settlement does not hold up the new puzzle.');
    check_sketch($send('cat8', ['action'=>'podium'])['leaders'] === [], 'The new month excludes points from the previous puzzle month.');

    $day = '2027-01-01';
    $dynamic = static fn($user, $body) => $send($user, $body + ['rules_version'=>2]);
    pet_sketch_set_rules($db, 2, $now);
    check_sketch($dynamic('cat1', ['action'=>'state'])['drawing_turns'] === 2, 'An unclaimed puzzle adopts the new number of drawings.');
    sketch_denied(fn() => $send('cat1', $op('claim', 1)));
    $first = $dynamic('cat1', $op('claim', 1));
    pet_sketch_set_rules($db, 3, $now);
    $rules = pet_sketch_rules($db, $now);
    check_sketch($rules['locked'] && $rules['today'] === 2 && $rules['default'] === 3, 'A started puzzle keeps its rules when the next default is changed.');
    check_sketch(!$dynamic('cat2', ['action'=>'result','date'=>$day])['result'], 'The public album does not reveal an active answer.');
    $dynamic('cat1', $op('publish', 1, ['lease'=>$first['lease'],'strokes'=>$ink]));
    $second = $dynamic('cat2', $op('claim', 2));
    check_sketch(!isset($second['word']) && $second['hint'] !== '' && $second['letters'] === mb_strlen($first['word']) && $second['reference'] === $ink,
        'A later painter gets the hint, length and previous picture without the answer.');
    $dynamic('cat2', $op('publish', 2, ['lease'=>$second['lease'],'strokes'=>$ink]));
    $guesser = $dynamic('cat3', $op('claim', 3));
    check_sketch(!isset($guesser['word'], $guesser['hint']) && $guesser['letters'] === mb_strlen($first['word']) && $guesser['reference'] === $ink,
        'The final participant receives a guessing turn at the configured position.');
    $dynamic('cat3', $op('guess', 3, ['lease'=>$guesser['lease'],'guess'=>$first['word']]));
    $album = $dynamic('cat4', ['action'=>'result','date'=>$day]);
    check_sketch($album['result'] && count($album['gallery']) === 2 && $album['winner'] === '小猫3', 'The solved album is public to other players.');
    check_sketch(array_column($dynamic('cat4', ['action'=>'podium'])['leaders'], 'score') === [1,1,1], 'The podium credits every finisher with custom rules.');

    $day = '2027-01-02';
    $now = $now->modify('+1 day');
    $first = $dynamic('cat1', $op('claim', 1));
    check_sketch($first['drawing_turns'] === 3, 'The next day uses the changed default.');
    $dynamic('cat1', $op('publish', 1, ['lease'=>$first['lease'],'strokes'=>$ink]));
    $now = $now->modify('+1 day');
    $closed = $dynamic('cat4', ['action'=>'result','date'=>$day]);
    check_sketch($closed['result'] && $closed['winner'] === null && count($closed['gallery']) === 1 && $closed['word'] === $first['word'],
        'An unfinished day publishes its answer and available drawings after closing.');
    echo "pet_sketch_test: OK\n";
} finally {
    unset($dynamic, $send, $db);
    if (is_file($file . '.start')) unlink($file . '.start');
    unlink($file);
}
