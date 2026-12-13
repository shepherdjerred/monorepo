CREATE TABLE discord_managed_role (
  guild_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  role_id TEXT,
  pending_name TEXT NOT NULL,
  PRIMARY KEY (guild_id, role_key),
  UNIQUE (guild_id, role_id)
);

CREATE TABLE discord_managed_member (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);
