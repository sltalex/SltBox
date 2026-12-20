ALTER TABLE pet_wand_training
    MODIFY points BIGINT UNSIGNED NOT NULL DEFAULT 0,
    MODIFY reach BIGINT UNSIGNED NOT NULL DEFAULT 0,
    MODIFY timing BIGINT UNSIGNED NOT NULL DEFAULT 0;

SET @wand_training_sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_wand_training' AND COLUMN_NAME='tracking'),
    'SELECT 1', 'ALTER TABLE pet_wand_training ADD focus BIGINT UNSIGNED NOT NULL DEFAULT 0, ADD tracking BIGINT UNSIGNED NOT NULL DEFAULT 0');
PREPARE wand_training_ddl FROM @wand_training_sql;
EXECUTE wand_training_ddl;
DEALLOCATE PREPARE wand_training_ddl;

ALTER TABLE pet_wand_scores
    MODIFY reach BIGINT UNSIGNED NOT NULL DEFAULT 0,
    MODIFY timing BIGINT UNSIGNED NOT NULL DEFAULT 0;

SET @wand_scores_sql = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_wand_scores' AND COLUMN_NAME='tracking'),
    'SELECT 1', 'ALTER TABLE pet_wand_scores ADD focus BIGINT UNSIGNED NOT NULL DEFAULT 0, ADD tracking BIGINT UNSIGNED NOT NULL DEFAULT 0');
PREPARE wand_scores_ddl FROM @wand_scores_sql;
EXECUTE wand_scores_ddl;
DEALLOCATE PREPARE wand_scores_ddl;
