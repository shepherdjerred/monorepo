-- Existing friendships are preserved. An empty pending consent requires a fresh sender review.
ALTER TABLE friends_request ADD COLUMN consent TEXT NOT NULL DEFAULT '';
ALTER TABLE friends_friendship ADD COLUMN low_consent TEXT NOT NULL DEFAULT '';
ALTER TABLE friends_friendship ADD COLUMN high_consent TEXT NOT NULL DEFAULT '';
ALTER TABLE friends_setting ADD COLUMN suggestions INTEGER NOT NULL DEFAULT 1 CHECK (suggestions IN (0, 1));

CREATE TABLE friends_suggestion (
  actor TEXT NOT NULL,
  other TEXT NOT NULL,
  shown_at BIGINT NOT NULL,
  dismissed INTEGER NOT NULL CHECK (dismissed IN (0, 1)),
  PRIMARY KEY (actor, other),
  CHECK (actor <> other)
);
