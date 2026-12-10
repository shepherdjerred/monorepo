-- A home its owner has shared with their friends; friends may visit it with /home <player> <name>.
ALTER TABLE essentials_homes ADD COLUMN shared BOOLEAN NOT NULL DEFAULT FALSE;
