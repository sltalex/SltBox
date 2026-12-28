<?php
declare(strict_types=1);

if (!defined('DESKBOX_API_ENTRY')) { http_response_code(404); exit; }

const MOYU_MAX_BYTES = 2 * 1024 * 1024;
const MOYU_MAX_PALETTE = 15;

function moyu_read(PDO $pdo, string $owner): array
{
    $query = $pdo->prepare('SELECT version, snapshot FROM moyu_ponds WHERE user_id = :owner');
    $query->execute(['owner' => $owner]);
    $row = $query->fetch(PDO::FETCH_ASSOC);
    return ['user_id' => $owner, 'version' => $row ? (int)$row['version'] : 0,
        'state' => $row ? json_decode($row['snapshot'], false, 16, JSON_THROW_ON_ERROR) : null];
}

function moyu_write(PDO $pdo, string $owner, array $body): array
{
    $operation = $body['operation_id'] ?? null;
    $state = $body['state'] ?? null;
    if (!is_string($operation) || !preg_match('/\A[0-9a-f]{32}\z/', $operation)) {
        throw new ApiError('invalid_operation_id', 'Invalid pond operation ID.', 422);
    }
    moyu_validate($state);
    $snapshot = json_encode($state, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    if (strlen($snapshot) > MOYU_MAX_BYTES) {
        throw new ApiError('request_too_large', 'Pond snapshot is too large.', 413);
    }
    $hash = hash('sha256', $snapshot);
    $pdo->beginTransaction();
    try {
        // Even the first save must serialize against another request for this account.
        $lock = $pdo->prepare('SELECT id FROM auth_users WHERE id = :owner' .
            ($pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' ? ' FOR UPDATE' : ''));
        $lock->execute(['owner' => $owner]);
        if ($lock->fetchColumn() === false) {
            throw new ApiError('invalid_session', 'Account is unavailable.', 401);
        }
        $query = $pdo->prepare('SELECT snapshot_hash FROM moyu_pond_operations WHERE user_id = :owner AND operation_id = :operation');
        $query->execute(['owner' => $owner, 'operation' => $operation]);
        $previous = $query->fetchColumn();
        if ($previous !== false) {
            if (!hash_equals($previous, $hash)) {
                throw new ApiError('operation_conflict', 'The pond operation already identifies a different snapshot.', 409);
            }
            $result = moyu_read($pdo, $owner);
        } else {
            $current = moyu_read($pdo, $owner);
            // Older clients drop the turtle collection and reset new fish palettes on save.
            if (isset($current['state']->pond->settings->turtleCollection) && ($body['pond_format'] ?? null) !== 2) {
                throw new ApiError('pond_upgrade_required', 'Update Box before saving this pond.', 409);
            }
            $version = $current['version'] + 1;
            $save = $pdo->prepare($version === 1
                ? 'INSERT INTO moyu_ponds (user_id, version, snapshot) VALUES (:owner, :version, :snapshot)'
                : 'UPDATE moyu_ponds SET version = :version, snapshot = :snapshot WHERE user_id = :owner');
            $save->execute(['owner' => $owner, 'version' => $version, 'snapshot' => $snapshot]);
            $record = $pdo->prepare('INSERT INTO moyu_pond_operations (user_id, operation_id, snapshot_hash) VALUES (:owner, :operation, :hash)');
            $record->execute(['owner' => $owner, 'operation' => $operation, 'hash' => $hash]);
            $result = ['user_id' => $owner, 'version' => $version, 'state' => $state];
        }
        $pdo->commit();
        return $result;
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) { $pdo->rollBack(); }
        throw $error;
    }
}

function moyu_validate(mixed $state): void
{
    $pond = $state->pond ?? null;
    $fish = $pond->fish ?? null;
    $memorial = $state->memorial ?? null;
    moyu_require(($state->schema ?? null) === 1 && $pond instanceof stdClass
        && is_array($fish) && count($fish) >= 1 && count($fish) <= 60
        && is_array($memorial) && count($memorial) <= 50, 'Invalid pond snapshot.');
    moyu_keys($state, ['schema', 'pond', 'memorial']);
    moyu_keys($pond, ['rev', 'fish', 'settings', 'daily']);
    moyu_require(!isset($pond->rev) || moyu_integer($pond->rev, 0, 9007199254740991), 'Invalid pond revision.');

    $ids = [];
    foreach ($fish as $item) {
        moyu_keys($item, ['id', 'name', 'palette', 'temper', 'size', 'baseSize',
            'growthBase', 'born', 'lastMeal', 'friend', 'seed', 'eaten', 'marks']);
        $id = $item->id ?? null;
        $marks = $item->marks ?? null;
        moyu_require(moyu_text($id, 80) && !isset($ids[$id]) && moyu_text($item->name ?? null, 12)
            && moyu_integer($item->palette ?? null, 0, MOYU_MAX_PALETTE) && is_array($marks) && count($marks) <= 400,
            'Invalid koi.');
        $ids[$id] = true;
        foreach (['size', 'baseSize'] as $key) { moyu_require(moyu_range($item->$key ?? null, .45, 1), 'Invalid koi size.'); }
        foreach (['eaten', 'growthBase'] as $key) { moyu_require(moyu_integer($item->$key ?? null, 0, 9999999), 'Invalid koi growth.'); }
        foreach (['born', 'lastMeal'] as $key) {
            moyu_require(!isset($item->$key) || moyu_range($item->$key, 0, 8640000000000000), 'Invalid koi date.');
        }
        moyu_require((!isset($item->temper) || in_array($item->temper, ['greedy', 'timid', 'loner', 'tame'], true))
            && (!isset($item->friend) || moyu_text($item->friend, 80))
            && (!isset($item->seed) || moyu_range($item->seed, 0, 9007199254740991)), 'Invalid koi traits.');
        foreach ($marks as $mark) {
            moyu_keys($mark, ['x', 'y', 'r', 'color']);
            $color = $mark->color ?? null;
            moyu_require(moyu_range($mark->x ?? null, -32, 32) && moyu_range($mark->y ?? null, -16, 16)
                && moyu_range($mark->r ?? null, 1, 8) && is_string($color)
                && preg_match('/\A#[0-9a-f]{6}\z/i', $color) === 1, 'Invalid koi paint mark.');
        }
    }

    $settings = $pond->settings ?? null;
    moyu_require($settings instanceof stdClass, 'Invalid pond settings.');
    $booleans = ['turtles', 'turtleNames', 'followDate', 'crabs', 'butterflies', 'names', 'chat', 'autoWeather', 'night',
        'feedMode', 'sfx', 'water', 'weatherSound', 'soundOn'];
    $levels = ['volume', 'waterVol', 'weatherVol', 'musicVol', 'rainAmount', 'snowAmount'];
    $choices = ['season' => ['spring', 'summer', 'autumn', 'winter'], 'weather' => ['sunny', 'cloudy', 'rain', 'snow'],
        'waterType' => ['lapping'], 'music' => ['off'], 'soundscapeVersion' => [2]];
    foreach ($settings as $key => $value) {
        if ($key === 'turtleCollection') {
            moyu_validate_turtles($value);
            continue;
        }
        $valid = match (true) {
            in_array($key, $booleans, true) => is_bool($value),
            in_array($key, $levels, true) => moyu_range($value, 0, 1),
            isset($choices[$key]) => in_array($value, $choices[$key], true),
            $key === 'speed' => moyu_range($value, .3, 2),
            $key === 'location' => $value === null || ($value instanceof stdClass
                && !array_diff(array_keys(get_object_vars($value)), ['name', 'latitude', 'longitude'])
                && moyu_text($value->name ?? null, 80)
                && moyu_range($value->latitude ?? null, -90, 90) && moyu_range($value->longitude ?? null, -180, 180)),
            default => false,
        };
        moyu_require($valid, 'Invalid or device-specific pond setting.');
    }

    $daily = $pond->daily ?? null;
    moyu_keys($daily, ['date', 'count', 'eaten']);
    moyu_require((($daily->date ?? null) === '' || moyu_date($daily->date ?? null))
        && moyu_integer($daily->count ?? null, 0, 999999), 'Invalid daily records.');
    if (isset($daily->eaten)) {
        moyu_require($daily->eaten instanceof stdClass && count(get_object_vars($daily->eaten)) <= 7,
            'Invalid feeding history.');
        foreach ($daily->eaten as $day => $count) {
            moyu_require(moyu_date($day) && moyu_integer($count, 0, 9999999), 'Invalid feeding record.');
        }
    }
    foreach ($memorial as $entry) {
        moyu_keys($entry, ['name', 'palette', 'eaten', 'marks', 'days', 'temper', 'at']);
        moyu_require(moyu_text($entry->name ?? null, 12) && moyu_integer($entry->palette ?? null, 0, MOYU_MAX_PALETTE)
            && moyu_integer($entry->eaten ?? null, 0, 9999999) && is_bool($entry->marks ?? null)
            && (!isset($entry->temper) || in_array($entry->temper, ['greedy', 'timid', 'loner', 'tame'], true))
            && (!isset($entry->at) || moyu_range($entry->at, 0, 8640000000000000))
            && (!isset($entry->days) || moyu_integer($entry->days, 0, 9999999)), 'Invalid memorial.');
    }
}

function moyu_validate_turtles(mixed $collection): void
{
    moyu_require(is_array($collection) && count($collection) <= 8, 'Invalid turtle collection.');
    $ids = [];
    foreach ($collection as $turtle) {
        moyu_keys($turtle, ['id', 'variant', 'name', 'size']);
        $id = $turtle->id ?? null;
        moyu_require(moyu_text($id, 80) && !isset($ids[$id])
            && moyu_integer($turtle->variant ?? null, 0, 3) && moyu_text($turtle->name ?? null, 12)
            && moyu_range($turtle->size ?? null, .6, 1.2), 'Invalid turtle.');
        $ids[$id] = true;
    }
}

function moyu_keys(mixed $value, array $fields): void
{
    moyu_require($value instanceof stdClass && !array_diff(array_keys(get_object_vars($value)), $fields),
        'Unknown or invalid pond fields.');
}

function moyu_require(bool $valid, string $message): void
{
    if (!$valid) { throw new ApiError('invalid_pond_state', $message, 422); }
}

function moyu_text(mixed $value, int $max): bool
{
    return is_string($value) && preg_match('/\A.{1,' . $max . '}\z/us', $value) === 1;
}

function moyu_range(mixed $value, float $min, float $max): bool
{
    return (is_int($value) || is_float($value)) && is_finite((float)$value) && $value >= $min && $value <= $max;
}

function moyu_integer(mixed $value, int $min, int $max): bool
{
    return is_int($value) && $value >= $min && $value <= $max;
}

function moyu_date(mixed $value): bool
{
    return is_string($value) && preg_match('/\A\d{4}-\d{2}-\d{2}\z/', $value) === 1;
}
