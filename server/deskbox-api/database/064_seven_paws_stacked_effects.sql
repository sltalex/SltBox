-- NULL preserves the previous ambient effect until its next equipment change.
SET @pet_effects_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pet_care' AND COLUMN_NAME = 'effects_json');
SET @pet_effects_sql = IF(@pet_effects_exists = 0,
 'ALTER TABLE pet_care ADD COLUMN effects_json TEXT NULL AFTER effect', 'SELECT 1');
PREPARE pet_effects_migration FROM @pet_effects_sql;
EXECUTE pet_effects_migration;
DEALLOCATE PREPARE pet_effects_migration;
