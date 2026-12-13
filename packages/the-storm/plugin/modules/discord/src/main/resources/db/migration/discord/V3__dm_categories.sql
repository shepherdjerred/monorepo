-- Keep the existing opt-in for match results. New notifications are opt-in.
ALTER TABLE discord_link ADD COLUMN dm_mail BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE discord_link ADD COLUMN dm_ticket_replies BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE discord_link ADD COLUMN dm_town_invites BOOLEAN NOT NULL DEFAULT FALSE;
