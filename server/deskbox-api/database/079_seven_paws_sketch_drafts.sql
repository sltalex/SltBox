SET @sketch_drafts_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_sketch_days' AND COLUMN_NAME='draft_version'),
    'SELECT 1', 'ALTER TABLE pet_sketch_days ADD draft_json MEDIUMTEXT NULL, ADD draft_version INT UNSIGNED NOT NULL DEFAULT 0');
PREPARE sketch_drafts_stmt FROM @sketch_drafts_ddl;
EXECUTE sketch_drafts_stmt;
DEALLOCATE PREPARE sketch_drafts_stmt;
