SET @pet_outfit_sql=IF((SELECT DATA_TYPE FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='pet_profiles' AND COLUMN_NAME='outfit_json')='text',
 'ALTER TABLE pet_profiles MODIFY COLUMN outfit_json MEDIUMTEXT NOT NULL', 'SELECT 1');
PREPARE pet_outfit_migration FROM @pet_outfit_sql;
EXECUTE pet_outfit_migration;
DEALLOCATE PREPARE pet_outfit_migration;
