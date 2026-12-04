-- Optional per-item PixelFX palette overrides. NULL uses upstream defaults.
SET @pet_palettes_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pet_care' AND COLUMN_NAME = 'effect_palettes_json');
SET @pet_palettes_sql = IF(@pet_palettes_exists = 0,
 'ALTER TABLE pet_care ADD COLUMN effect_palettes_json TEXT NULL AFTER effects_json', 'SELECT 1');
PREPARE pet_palettes_migration FROM @pet_palettes_sql;
EXECUTE pet_palettes_migration;
DEALLOCATE PREPARE pet_palettes_migration;
