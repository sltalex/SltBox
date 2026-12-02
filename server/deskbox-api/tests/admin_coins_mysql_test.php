<?php
declare(strict_types=1);

// Opt-in integration test. All fixture rows and balance/audit changes are rolled back.
define('DESKBOX_API_ENTRY', true);
require dirname(__DIR__) . '/api/_app/bootstrap.php';
require dirname(__DIR__) . '/api/_app/account_data.php';
require dirname(__DIR__) . '/api/_app/admin.php';
require dirname(__DIR__) . '/api/_app/admin_web.php';

final class AdminCoinsFixturePdo extends PDO
{
    private bool $nested = false;
    public function beginTransaction(): bool
    {
        if (!$this->inTransaction()) { return parent::beginTransaction(); }
        if ($this->nested) { throw new LogicException('Unexpected nested fixture transaction.'); }
        $this->exec('SAVEPOINT admin_coins_fixture');
        $this->nested = true;
        return true;
    }
    public function commit(): bool
    {
        if (!$this->nested) { throw new LogicException('The integration fixture must never commit.'); }
        $this->exec('RELEASE SAVEPOINT admin_coins_fixture');
        $this->nested = false;
        return true;
    }
    public function rollBack(): bool
    {
        if (!$this->nested) { return parent::rollBack(); }
        $this->exec('ROLLBACK TO SAVEPOINT admin_coins_fixture');
        $this->exec('RELEASE SAVEPOINT admin_coins_fixture');
        $this->nested = false;
        return true;
    }
}

$configPath = getenv('DESKBOX_MYSQL_TEST_CONFIG');
if (!$configPath) { fwrite(STDERR, "Set DESKBOX_MYSQL_TEST_CONFIG to opt in.\n"); exit(2); }
$config = require $configPath;
$pdo = new AdminCoinsFixturePdo($config['dsn'], $config['username'], $config['password'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    PDO::ATTR_EMULATE_PREPARES => false,
]);
if ($pdo->getAttribute(PDO::ATTR_DRIVER_NAME) !== 'mysql') { throw new RuntimeException('MySQL is required.'); }
$actor = $pdo->query('SELECT user_id FROM admin_bootstrap WHERE id = 1')->fetchColumn();
if (!$actor) { throw new RuntimeException('An existing administrator is required.'); }
$id = auth_random_id();
$username = 'coin_test_' . substr($id, 0, 16);
$pdo->beginTransaction();
try {
    $pdo->prepare('INSERT INTO auth_users (id, username, username_normalized, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        ->execute([$id, $username, $username, password_hash(auth_random_id(), PASSWORD_DEFAULT), '2026-12-01 00:00:00', '2026-12-01 00:00:00']);
    $_SESSION = ['csrf' => str_repeat('a', 64)];
    foreach ([125, 125, 40, 0] as $balance) {
        $result = admin_page_mutate($pdo, ['user_id' => $actor], [
            'csrf' => $_SESSION['csrf'], 'operation' => 'set_coins', 'target_id' => $id, 'coins' => (string)$balance,
        ]);
        $query = $pdo->prepare('SELECT coins FROM aquarium_profiles WHERE user_id = ?');
        $query->execute([$id]);
        if ($result !== 'set_coins' || (int)$query->fetchColumn() !== $balance) {
            throw new RuntimeException('Saving coins through web management did not persist the exact balance.');
        }
    }
    $query = $pdo->prepare('SELECT delta, balance FROM aquarium_wallet_entries WHERE user_id = ? ORDER BY id');
    $query->execute([$id]);
    $rows = $query->fetchAll();
    $actual = array_map(static fn(array $row): array => [(int)$row['delta'], (int)$row['balance']], $rows);
    if ($actual !== [[125, 125], [-85, 40], [-40, 0]]) { throw new RuntimeException('Incorrect wallet history.'); }
    $query = $pdo->prepare("SELECT COUNT(*) FROM admin_audit WHERE target_id = ? AND result = 'success'");
    $query->execute([$id]);
    if ((int)$query->fetchColumn() !== 4) { throw new RuntimeException('Missing administrator audit records.'); }
    echo "admin_coins_mysql_test: OK (web save, exact balances, wallet, audit; fixture rolled back)\n";
} finally {
    while ($pdo->inTransaction()) { $pdo->rollBack(); }
    $query = $pdo->prepare('SELECT COUNT(*) FROM auth_users WHERE id = ?');
    $query->execute([$id]);
    if ((int)$query->fetchColumn() !== 0) { throw new RuntimeException('Fixture cleanup failed.'); }
}
