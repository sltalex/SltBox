-- Independent cursor equipment; existing keyboard and ambient effects remain equipped.
SET @pet_cursor_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pet_care' AND COLUMN_NAME = 'cursor_effect');
SET @pet_cursor_sql = IF(@pet_cursor_exists = 0,
 'ALTER TABLE pet_care ADD COLUMN cursor_effect VARCHAR(32) NOT NULL DEFAULT '''' AFTER impact', 'SELECT 1');
PREPARE pet_cursor_migration FROM @pet_cursor_sql;
EXECUTE pet_cursor_migration;
DEALLOCATE PREPARE pet_cursor_migration;
