-- Players can mute the remaining skill chat lines or switch skills off
-- entirely; hint_shown records the one-time "Too noisy?" tip.
ALTER TABLE skills_preferences ADD COLUMN chat_notifications INTEGER NOT NULL DEFAULT 1;
ALTER TABLE skills_preferences ADD COLUMN skills_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE skills_preferences ADD COLUMN hint_shown INTEGER NOT NULL DEFAULT 0;
