CREATE TABLE IF NOT EXISTS pet_party_interactions (
    party_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    state_json JSON NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
