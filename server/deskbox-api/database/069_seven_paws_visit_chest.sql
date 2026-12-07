SET @chest_marker_exists=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_sessions' AND COLUMN_NAME='return_chest_id');
SET @chest_marker_sql=IF(@chest_marker_exists=0,
 'ALTER TABLE pet_sessions ADD COLUMN return_chest_id CHAR(32) NULL', 'SELECT 1');
PREPARE chest_marker_migration FROM @chest_marker_sql;
EXECUTE chest_marker_migration;
DEALLOCATE PREPARE chest_marker_migration;
SET @chest_reward_exists=(SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_desktop_pickups' AND COLUMN_NAME='reward_coins');
SET @chest_reward_sql=IF(@chest_reward_exists=0,
 'ALTER TABLE pet_desktop_pickups ADD COLUMN reward_coins SMALLINT UNSIGNED NULL', 'SELECT 1');
PREPARE chest_reward_migration FROM @chest_reward_sql;
EXECUTE chest_reward_migration;
DEALLOCATE PREPARE chest_reward_migration;
