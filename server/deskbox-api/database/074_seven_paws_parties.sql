CREATE TABLE IF NOT EXISTS pet_party_members (
 user_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 party_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 joined_at BIGINT NOT NULL,
 settled_at BIGINT NOT NULL,
 KEY ix_pet_party_room(party_id, user_id),
 CONSTRAINT fk_pet_party_owner FOREIGN KEY(user_id) REFERENCES pet_profiles(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
