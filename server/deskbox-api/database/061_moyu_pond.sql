CREATE TABLE IF NOT EXISTS moyu_ponds (
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    version BIGINT NOT NULL,
    snapshot MEDIUMTEXT NOT NULL,
    CONSTRAINT fk_moyu_pond_owner FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS moyu_pond_operations (
    user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    operation_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    snapshot_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (user_id, operation_id),
    CONSTRAINT fk_moyu_operation_pond FOREIGN KEY (user_id) REFERENCES moyu_ponds(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
