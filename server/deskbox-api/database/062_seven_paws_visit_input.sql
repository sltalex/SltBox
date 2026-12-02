CREATE TABLE IF NOT EXISTS pet_input_activity (
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 home_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 epoch CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 seq BIGINT NOT NULL, typing INT NOT NULL DEFAULT 0, mouse INT NOT NULL DEFAULT 0,
 updated_at BIGINT NOT NULL,
 CONSTRAINT fk_pet_input_owner FOREIGN KEY(user_id) REFERENCES pet_profiles(user_id) ON DELETE CASCADE,
 CONSTRAINT fk_pet_input_home FOREIGN KEY(home_id) REFERENCES pet_profiles(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
