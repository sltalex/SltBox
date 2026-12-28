CREATE TABLE IF NOT EXISTS pet_sketch_settings (
    id TINYINT UNSIGNED PRIMARY KEY,
    drawing_turns TINYINT UNSIGNED NOT NULL DEFAULT 5
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO pet_sketch_settings(id,drawing_turns) VALUES(1,5);

SET @sketch_rules_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_sketch_days' AND COLUMN_NAME='drawing_turns'),
    'SELECT 1', 'ALTER TABLE pet_sketch_days ADD drawing_turns TINYINT UNSIGNED NOT NULL DEFAULT 5');
PREPARE sketch_rules_stmt FROM @sketch_rules_ddl;
EXECUTE sketch_rules_stmt;
DEALLOCATE PREPARE sketch_rules_stmt;
