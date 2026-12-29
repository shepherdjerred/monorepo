CREATE TABLE settings_news (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient TEXT NOT NULL,
  section TEXT NOT NULL,
  actor TEXT NOT NULL,
  town TEXT NOT NULL,
  managers INTEGER NOT NULL,
  important INTEGER NOT NULL,
  mandatory INTEGER NOT NULL,
  pending_request INTEGER NOT NULL,
  detail TEXT NOT NULL,
  occurred_at BIGINT NOT NULL
);
CREATE INDEX settings_news_recent ON settings_news(recipient, sequence);

CREATE TABLE settings_preferences (
  player TEXT NOT NULL,
  section TEXT NOT NULL,
  mode TEXT NOT NULL,
  seen INTEGER NOT NULL,
  PRIMARY KEY(player, section)
);

CREATE TABLE settings_receipt (
  receipt TEXT PRIMARY KEY NOT NULL,
  actor TEXT NOT NULL,
  owner TEXT NOT NULL,
  target TEXT NOT NULL,
  area TEXT NOT NULL,
  scope TEXT NOT NULL,
  before_value TEXT NOT NULL,
  after_value TEXT NOT NULL,
  reason TEXT NOT NULL,
  operation TEXT NOT NULL,
  outcome TEXT NOT NULL,
  recorded BIGINT NOT NULL
);
CREATE INDEX settings_receipt_owner ON settings_receipt(owner, recorded);
