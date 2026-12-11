CREATE TABLE IF NOT EXISTS pet_water_goals (
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 effective_day CHAR(10) NOT NULL,
 goal_ml SMALLINT UNSIGNED NOT NULL,
 PRIMARY KEY(user_id,effective_day),
 CONSTRAINT fk_pet_water_goals_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_water_groups (
 code CHAR(8) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 owner_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 start_day CHAR(10) NOT NULL,
 end_day CHAR(10) NOT NULL,
 CONSTRAINT fk_pet_water_groups_owner FOREIGN KEY(owner_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_water_group_members (
 code CHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 joined_day CHAR(10) NOT NULL,
 PRIMARY KEY(code,user_id), KEY ix_pet_water_group_members_user(user_id),
 CONSTRAINT fk_pet_water_group_members_group FOREIGN KEY(code) REFERENCES pet_water_groups(code) ON DELETE CASCADE,
 CONSTRAINT fk_pet_water_group_members_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_water_clinks (
 session_id CHAR(32) NOT NULL,
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 PRIMARY KEY(session_id,user_id),
 CONSTRAINT fk_pet_water_clinks_user FOREIGN KEY(user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
