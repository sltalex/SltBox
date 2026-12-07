-- Preserve active legacy effects as one animal until a quantity is explicitly selected.
SET @pet_counts_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pet_care' AND COLUMN_NAME = 'effect_counts_json');
SET @pet_counts_sql = IF(@pet_counts_exists = 0,
 'ALTER TABLE pet_care ADD COLUMN effect_counts_json TEXT NULL AFTER effects_json', 'SELECT 1');
PREPARE pet_counts_migration FROM @pet_counts_sql;
EXECUTE pet_counts_migration;
DEALLOCATE PREPARE pet_counts_migration;
