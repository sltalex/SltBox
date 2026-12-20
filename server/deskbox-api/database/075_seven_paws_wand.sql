CREATE TABLE IF NOT EXISTS pet_wand_rounds (
    id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    mode VARCHAR(8) NOT NULL,
    scope_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    starts_at BIGINT NOT NULL,
    ends_at BIGINT NOT NULL,
    seed CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    UNIQUE KEY ix_pet_wand_slot (mode, scope_id, starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_wand_scores (
    round_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    attempts SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    catches SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    last_beat SMALLINT NOT NULL DEFAULT -1,
    last_hit TINYINT NOT NULL DEFAULT 0,
    reach TINYINT UNSIGNED NOT NULL DEFAULT 0,
    timing TINYINT UNSIGNED NOT NULL DEFAULT 0,
    settled TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY (round_id, user_id),
    KEY ix_pet_wand_score_user (user_id, round_id),
    FOREIGN KEY (round_id) REFERENCES pet_wand_rounds(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES pet_profiles(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_wand_training (
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    points TINYINT UNSIGNED NOT NULL DEFAULT 0,
    reach TINYINT UNSIGNED NOT NULL DEFAULT 0,
    timing TINYINT UNSIGNED NOT NULL DEFAULT 0,
    reward_day CHAR(10) NOT NULL DEFAULT '',
    rewarded_today TINYINT UNSIGNED NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES pet_profiles(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_wand_attempts (
    round_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    beat TINYINT UNSIGNED NOT NULL,
    hit TINYINT NOT NULL,
    PRIMARY KEY (round_id, user_id, beat),
    FOREIGN KEY (round_id, user_id) REFERENCES pet_wand_scores(round_id, user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
