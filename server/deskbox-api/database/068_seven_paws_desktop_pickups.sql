SET @pet_pickup_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_care' AND COLUMN_NAME='pickup_next_at');
SET @pet_pickup_sql = IF(@pet_pickup_exists=0,
 'ALTER TABLE pet_care ADD COLUMN pickup_next_at BIGINT NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE pet_pickup_migration FROM @pet_pickup_sql;
EXECUTE pet_pickup_migration;
DEALLOCATE PREPARE pet_pickup_migration;
CREATE TABLE IF NOT EXISTS pet_desktop_pickups (
 id CHAR(32) NOT NULL PRIMARY KEY,
 user_id CHAR(32) NOT NULL,
 kind VARCHAR(32) NOT NULL,
 slot TINYINT UNSIGNED NOT NULL,
 spawned_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL,
 collected_at BIGINT NULL,
 KEY ix_pet_pickups_user_expiry (user_id,expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
