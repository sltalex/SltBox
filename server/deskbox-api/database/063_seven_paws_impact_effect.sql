-- Independent keyboard effects; keep existing ambient equipment intact. Safe to rerun on MySQL 5.6+.
SET @pet_impact_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pet_care' AND COLUMN_NAME = 'impact');
SET @pet_impact_sql = IF(@pet_impact_exists = 0,
 'ALTER TABLE pet_care ADD COLUMN impact VARCHAR(32) NOT NULL DEFAULT '''' AFTER effect', 'SELECT 1');
PREPARE pet_impact_migration FROM @pet_impact_sql;
EXECUTE pet_impact_migration;
DEALLOCATE PREPARE pet_impact_migration;
