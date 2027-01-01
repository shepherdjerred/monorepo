-- "Save your games": what one person asked Scout to keep for their own Riot
-- account. Nothing writes these tables yet.
--
-- The previous release never sees the new tables or columns. It can go on
-- changing links: the trigger below deletes only from the new tables.
-- The timeouts bound how long the foreign key and the trigger can wait for
-- their locks on "RiotAccountPreference".
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "ErasedPuuid"
ADD COLUMN "personalFilesCleanedAt" TIMESTAMPTZ (3),
ADD COLUMN "personalStoreCleanedAt" TIMESTAMPTZ (3);

CREATE TABLE "RiotAccountTracking" (
    "puuid" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT FALSE,
    "enabledAt" TIMESTAMPTZ (3),
    "answeredAt" TIMESTAMPTZ (3),
    "mode" TEXT NOT NULL DEFAULT 'continuous',
    "region" TEXT,
    "regionCheckedAt" TIMESTAMPTZ (3),
    "importState" TEXT NOT NULL DEFAULT 'pending',
    "importCursor" BIGINT NOT NULL DEFAULT 0,
    "lastMatchId" TEXT,
    "lastMatchTime" TIMESTAMPTZ (3),
    "lastCheckedAt" TIMESTAMPTZ (3),
    "nextCheckAt" TIMESTAMPTZ (3),
    "failures" BIGINT NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "claimId" TEXT,
    "claimedUntil" TIMESTAMPTZ (3),
    "soloRank" TEXT,
    "flexRank" TEXT,
    "rankFetchedAt" TIMESTAMPTZ (3),
    "liveGame" TEXT,
    "liveCheckedAt" TIMESTAMPTZ (3),
    "createdAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ (3) NOT NULL,
    CONSTRAINT "RiotAccountTracking_pkey" PRIMARY KEY ("puuid"),
    CONSTRAINT "RiotAccountTracking_puuid_fkey"
    FOREIGN KEY ("puuid") REFERENCES "RiotAccountPreference" ("puuid")
    ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RiotAccountTracking_mode_check"
    CHECK ("mode" IN ('continuous', 'on_demand')),
    CONSTRAINT "RiotAccountTracking_importState_check"
    CHECK ("importState" IN ('pending', 'running', 'done')),
    -- Saving is never on for someone who wasn't asked.
    CONSTRAINT "RiotAccountTracking_enabled_check"
    CHECK (
        NOT "enabled"
        OR ("enabledAt" IS NOT NULL AND "answeredAt" IS NOT NULL)
    ),
    CONSTRAINT "RiotAccountTracking_nextCheckAt_check"
    CHECK (
        "nextCheckAt" IS NULL OR ("enabled" AND "mode" = 'continuous')
    ),
    -- Turning saving off must cancel the pass that holds the account.
    CONSTRAINT "RiotAccountTracking_claim_check"
    CHECK (
        ("claimId" IS NULL) = ("claimedUntil" IS NULL)
        AND ("claimId" IS NULL OR "enabled")
    ),
    -- A code of ours. Riot's own text holds player IDs.
    CONSTRAINT "RiotAccountTracking_lastError_check"
    CHECK ("lastError" ~ '^[a-z0-9_]{1,40}$')
);

CREATE INDEX "RiotAccountTracking_enabled_nextCheckAt_idx"
ON "RiotAccountTracking" ("enabled", "nextCheckAt");

CREATE TABLE "PersonalMatch" (
    "puuid" TEXT NOT NULL,
    "riotMatchId" TEXT NOT NULL,
    "gameEndAt" TIMESTAMPTZ (3) NOT NULL,
    "store" TEXT NOT NULL,
    "rankBefore" TEXT,
    "rankAfter" TEXT,
    "savedAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PersonalMatch_pkey" PRIMARY KEY ("puuid", "riotMatchId"),
    CONSTRAINT "PersonalMatch_puuid_fkey"
    FOREIGN KEY ("puuid") REFERENCES "RiotAccountTracking" ("puuid")
    ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PersonalMatch_store_check"
    CHECK ("store" IN ('personal', 'main'))
);

CREATE INDEX "PersonalMatch_puuid_gameEndAt_idx"
ON "PersonalMatch" ("puuid", "gameEndAt");
CREATE INDEX "PersonalMatch_riotMatchId_idx"
ON "PersonalMatch" ("riotMatchId");

-- The main store's nightly rebuild reads everything under games/, so a file
-- under any other name than personal/v1/ could reach a server.
CREATE TABLE "PersonalMatchObject" (
    "riotMatchId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "saveStartedAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "storedAt" TIMESTAMPTZ (3),
    "stagedAt" TIMESTAMPTZ (3),
    "participantHashes" TEXT[],
    CONSTRAINT "PersonalMatchObject_pkey" PRIMARY KEY ("riotMatchId"),
    CONSTRAINT "PersonalMatchObject_objectKey_key" UNIQUE ("objectKey"),
    CONSTRAINT "PersonalMatchObject_objectKey_check"
    CHECK ("objectKey" LIKE 'personal/v1/games/%'),
    -- A game with no hashes can't be found for an erased player. The account
    -- that saved it always has one.
    CONSTRAINT "PersonalMatchObject_participantHashes_check"
    CHECK (
        "participantHashes" IS NOT NULL
        AND CARDINALITY("participantHashes") > 0
        AND ARRAY_POSITION("participantHashes", NULL) IS NULL
    ),
    CONSTRAINT "PersonalMatchObject_stagedAt_check"
    CHECK ("stagedAt" IS NULL OR "storedAt" IS NOT NULL)
);

CREATE INDEX "PersonalMatchObject_storedAt_saveStartedAt_idx"
ON "PersonalMatchObject" ("storedAt", "saveStartedAt");
CREATE INDEX "PersonalMatchObject_participantHashes_idx"
ON "PersonalMatchObject" USING gin ("participantHashes");

CREATE TABLE "PersonalRequest" (
    "id" TEXT NOT NULL,
    "puuid" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "riotMatchId" TEXT,
    "resultKey" TEXT,
    "createdAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ (3),
    CONSTRAINT "PersonalRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PersonalRequest_puuid_fkey"
    FOREIGN KEY ("puuid") REFERENCES "RiotAccountTracking" ("puuid")
    ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PersonalRequest_kind_check"
    CHECK (
        "kind" IN ('check', 'live', 'timeline')
        AND ("kind" = 'timeline') = ("riotMatchId" IS NOT NULL)
    ),
    CONSTRAINT "PersonalRequest_resultKey_check"
    CHECK ("resultKey" LIKE 'personal/v1/timelines/%')
);

CREATE INDEX "PersonalRequest_puuid_createdAt_idx"
ON "PersonalRequest" ("puuid", "createdAt");
CREATE INDEX "PersonalRequest_createdAt_idx"
ON "PersonalRequest" ("createdAt");

CREATE TABLE "PersonalObjectDeletion" (
    "objectKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ (3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PersonalObjectDeletion_pkey" PRIMARY KEY ("objectKey"),
    CONSTRAINT "PersonalObjectDeletion_objectKey_check"
    CHECK ("objectKey" LIKE 'personal/v1/%')
);

-- A deleted account leaves its link behind with no owner, and the next person
-- to prove that Riot account takes over the same row. Without this they would
-- get the last owner's games, with saving already on. Going straight from one
-- owner to another keeps the games: only combining accounts, the clean-up
-- after it, linking Discord and undoing a combine do that.
CREATE FUNCTION PERSONAL_TRACKING_NEEDS_OWNER() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    DELETE FROM "RiotAccountTracking" WHERE "puuid" = NEW."puuid";
    RETURN NULL;
END;
$$;

CREATE TRIGGER personal_tracking_needs_owner
AFTER UPDATE OF "ownerDiscordId" ON "RiotAccountPreference"
FOR EACH ROW
WHEN (new."ownerDiscordId" IS NULL)
EXECUTE FUNCTION PERSONAL_TRACKING_NEEDS_OWNER();

-- The trigger above can't see a tracking row that isn't committed yet, so an
-- account deleted at the same moment would leave one behind. This locks the
-- link until the new row commits, and refuses a link that has no owner. It
-- doesn't check whose link it is; the code that turns saving on does.
CREATE FUNCTION PERSONAL_TRACKING_LOCKS_OWNER() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM 1 FROM "RiotAccountPreference"
    WHERE "puuid" = NEW."puuid" AND "ownerDiscordId" IS NOT NULL
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'personal tracking needs a link with an owner';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER personal_tracking_locks_owner
BEFORE INSERT ON "RiotAccountTracking"
FOR EACH ROW
EXECUTE FUNCTION PERSONAL_TRACKING_LOCKS_OWNER();

-- A request holds the only name of the timeline file made for it, and goes
-- with the tracking row. The file must still be deleted.
CREATE FUNCTION PERSONAL_REQUEST_FILE_GOES_TOO() RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO "PersonalObjectDeletion" ("objectKey")
    VALUES (OLD."resultKey")
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END;
$$;

CREATE TRIGGER personal_request_file_goes_too
AFTER DELETE ON "PersonalRequest"
FOR EACH ROW
WHEN (old."resultKey" IS NOT NULL)
EXECUTE FUNCTION PERSONAL_REQUEST_FILE_GOES_TOO();
