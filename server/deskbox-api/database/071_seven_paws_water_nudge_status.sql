SET @water_snooze_exists=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_water_nudges' AND COLUMN_NAME='snoozed_until');
SET @water_snooze_sql=IF(@water_snooze_exists=0,
 'ALTER TABLE pet_water_nudges ADD COLUMN snoozed_until BIGINT NULL', 'SELECT 1');
PREPARE water_snooze_migration FROM @water_snooze_sql;
EXECUTE water_snooze_migration;
DEALLOCATE PREPARE water_snooze_migration;

SET @water_ignore_exists=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_water_nudges' AND COLUMN_NAME='ignored_at');
SET @water_ignore_sql=IF(@water_ignore_exists=0,
 'ALTER TABLE pet_water_nudges ADD COLUMN ignored_at BIGINT NULL', 'SELECT 1');
PREPARE water_ignore_migration FROM @water_ignore_sql;
EXECUTE water_ignore_migration;
DEALLOCATE PREPARE water_ignore_migration;
