CREATE TABLE IF NOT EXISTS pet_water_preferences (
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 prefs_json TEXT NOT NULL,
 CONSTRAINT fk_pet_water_preferences_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_water_entries (
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 entry_id CHAR(32) NOT NULL,
 local_day CHAR(10) NOT NULL,
 local_time CHAR(5) NOT NULL,
 ml SMALLINT UNSIGNED NOT NULL,
 recorded_at BIGINT NOT NULL,
 PRIMARY KEY(user_id,entry_id), KEY ix_pet_water_day(user_id,local_day),
 CONSTRAINT fk_pet_water_entries_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_water_nudges (
 id CHAR(32) PRIMARY KEY,
 sender CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 recipient CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 created_at BIGINT NOT NULL,
 replied_at BIGINT NULL,
 KEY ix_pet_water_sender(sender,created_at), KEY ix_pet_water_recipient(recipient,created_at),
 CONSTRAINT fk_pet_water_nudges_sender FOREIGN KEY(sender) REFERENCES auth_users(id) ON DELETE CASCADE,
 CONSTRAINT fk_pet_water_nudges_recipient FOREIGN KEY(recipient) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
