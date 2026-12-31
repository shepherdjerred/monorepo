-- When each member joined. Null for members who joined before this was recorded; their dates are
-- unknown and never guessed.
ALTER TABLE towns_member ADD COLUMN joined_at BIGINT;

-- One row: when recording began.
CREATE TABLE towns_join_recording (since BIGINT NOT NULL);
INSERT INTO towns_join_recording (since) VALUES (CAST(strftime('%s', 'now') AS INTEGER) * 1000);
