-- Mutual friendships, stored once per pair with the lower id (as text) first.
CREATE TABLE friends_friendship (
  player_low TEXT NOT NULL,
  player_high TEXT NOT NULL,
  since BIGINT NOT NULL,
  PRIMARY KEY (player_low, player_high),
  CHECK (player_low < player_high)
);
CREATE INDEX friends_friendship_high ON friends_friendship(player_high);

-- Pending requests, kept until the recipient answers or the sender withdraws.
CREATE TABLE friends_request (
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  sent_at BIGINT NOT NULL,
  PRIMARY KEY (sender, recipient),
  CHECK (sender <> recipient)
);
CREATE INDEX friends_request_recipient ON friends_request(recipient);

-- Per-player switches. A player without a row has online notices on and
-- friend teleport auto-accept off.
CREATE TABLE friends_setting (
  player TEXT PRIMARY KEY NOT NULL,
  notify_online INTEGER NOT NULL CHECK (notify_online IN (0, 1)),
  tpa_auto INTEGER NOT NULL CHECK (tpa_auto IN (0, 1))
);
