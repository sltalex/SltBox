CREATE TABLE IF NOT EXISTS pet_sketch_days (
    day CHAR(10) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    answer VARCHAR(24) NOT NULL,
    turn TINYINT UNSIGNED NOT NULL DEFAULT 1,
    holder CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    lease CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    deadline BIGINT NULL,
    remaining TINYINT UNSIGNED NOT NULL DEFAULT 3
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_sketch_drawings (
    day CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    turn TINYINT UNSIGNED NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(80) NOT NULL,
    strokes MEDIUMTEXT NOT NULL,
    PRIMARY KEY (day, turn),
    UNIQUE KEY ix_pet_sketch_painter (day, user_id),
    KEY ix_pet_sketch_painter_score (user_id, day),
    FOREIGN KEY (day) REFERENCES pet_sketch_days(day) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_sketch_guessers (
    day CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(80) NOT NULL,
    won TINYINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, user_id),
    KEY ix_pet_sketch_guesser_score (user_id, won),
    FOREIGN KEY (day) REFERENCES pet_sketch_days(day) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_sketch_operations (
    day CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    operation_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    outcome VARCHAR(16) NOT NULL,
    PRIMARY KEY (day, user_id, operation_id),
    FOREIGN KEY (day) REFERENCES pet_sketch_days(day) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pet_sketch_first_readers (
    day CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (day, user_id),
    FOREIGN KEY (day) REFERENCES pet_sketch_days(day) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
