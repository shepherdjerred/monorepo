-- "User"."discordId" stops meaning "Discord ID" and becomes the account key
-- (Prisma field `User.id`). Who a person is on Discord moves to its own table,
-- so an account can exist without Discord.
-- "User" is not changed: the previous release reads and writes "discordId" by
-- name, and keeps running against this schema because it never sees the new
-- table. An account it creates after this backfill has no row here; the
-- application reads such an account's key as its Discord ID and adds the row at
-- the next sign-in.
-- The timeouts bound how long the foreign key can wait for its lock on "User".
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE "DiscordIdentity" (
    "discordUserId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DiscordIdentity_pkey" PRIMARY KEY ("discordUserId"),
    CONSTRAINT "DiscordIdentity_userId_key" UNIQUE ("userId"),
    CONSTRAINT "DiscordIdentity_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User" ("discordId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "DiscordIdentity" ("discordUserId", "userId")
SELECT
    "discordId" AS "discordUserId",
    "discordId" AS "userId"
FROM "User"
WHERE "discordId" ~ '^[0-9]{17,20}$';
