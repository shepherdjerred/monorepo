import { describe, expect, test, vi } from "vitest";
import {
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RawMatchSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
  type RawMatch,
  type RawParticipant,
  type Region,
  type RiotMatchId,
} from "@scout-for-lol/data";
import {
  aggregateSocialGraph,
  createParticipantCache,
  mergeSocialGraphSuggestions,
  summarizeRawMatch,
} from "#src/lib/teammates/social-graph-cache.ts";
import {
  expandSocialGraph,
  type SocialGraphDeps,
} from "#src/lib/teammates/social-graph.ts";

const GUILD_ID = DiscordGuildIdSchema.parse("100000000000000001");
const REGION: Region = "AMERICA_NORTH";

function puuid(name: string) {
  return LeaguePuuidSchema.parse(name.padEnd(78, "0"));
}

function matchId(num: number): RiotMatchId {
  return RiotMatchIdSchema.parse(`NA1_${(5_000_000_000 + num).toString()}`);
}

const SEED_A = puuid("seed-a");
const SEED_B = puuid("seed-b");
const MUTUAL = puuid("mutual-friend");
const DUO_ONLY = puuid("duo-only");
const RANDO = puuid("rando");
const TRACKED = puuid("tracked");

const MATCH_FIXTURE_FILE = `${import.meta.dir}/../../league/tasks/postmatch/testdata/match-clash-s3.json`;

async function loadMatchTemplate(): Promise<RawMatch> {
  return RawMatchSchema.parse(
    JSON.parse(await Bun.file(MATCH_FIXTURE_FILE).text()),
  );
}

type SeatSpec = {
  puuid: RawParticipant["puuid"];
  team: number;
  name?: string;
  tag?: string;
};

function buildMatchFixture(
  templateMatch: RawMatch,
  id: RiotMatchId,
  seats: readonly SeatSpec[],
  options?: { isCustom?: boolean; endedAt?: number },
): RawMatch {
  const sampleSeat = templateMatch.info.participants[0];
  if (sampleSeat === undefined) throw new Error("missing sample participant");
  const copy = structuredClone(templateMatch);
  copy.metadata.matchId = id;
  const participantIds: string[] = [];
  for (const seat of seats) {
    if (seat.puuid !== null) participantIds.push(seat.puuid);
  }
  copy.metadata.participants = participantIds;
  copy.info.participants = seats.map((seat) => ({
    ...sampleSeat,
    puuid: seat.puuid,
    teamId: seat.team,
    riotIdGameName: seat.name,
    riotIdTagline: seat.tag ?? "NA1",
  }));
  if (options?.isCustom === true) {
    copy.info.gameType = "CUSTOM_GAME";
    copy.info.queueId = 0;
  }
  if (options?.endedAt !== undefined) {
    copy.info.gameEndTimestamp = options.endedAt;
  }
  return copy;
}

describe("aggregateSocialGraph", () => {
  test("floats mutual friends of 2+ tracked players above single-seed teammates with equal games", async () => {
    const base = await loadMatchTemplate();
    const rounds = [
      // Mutual plays 1 game with Seed A and 1 game with Seed B (2 games total, 2 distinct seeds).
      {
        region: REGION,
        summary: summarizeRawMatch(
          buildMatchFixture(
            base,
            matchId(1),
            [
              { puuid: SEED_A, team: 100, name: "Alice" },
              { puuid: MUTUAL, team: 100, name: "Mutual" },
              { puuid: DUO_ONLY, team: 100, name: "DuoOnly" },
            ],
            { endedAt: 1000 },
          ),
        ),
      },
      {
        region: REGION,
        summary: summarizeRawMatch(
          buildMatchFixture(
            base,
            matchId(2),
            [
              { puuid: SEED_B, team: 100, name: "Bob" },
              { puuid: MUTUAL, team: 100, name: "Mutual" },
            ],
            { endedAt: 2000 },
          ),
        ),
      },
      // DuoOnly plays a 2nd game with Seed A only (2 games total, 1 seed, more recent).
      {
        region: REGION,
        summary: summarizeRawMatch(
          buildMatchFixture(
            base,
            matchId(3),
            [
              { puuid: SEED_A, team: 100, name: "Alice" },
              { puuid: DUO_ONLY, team: 100, name: "DuoOnly" },
            ],
            { endedAt: 9000 },
          ),
        ),
      },
    ];

    const suggestions = aggregateSocialGraph({
      rounds,
      seedPuuids: new Set([SEED_A, SEED_B]),
      seedAliases: new Map([
        [SEED_A, "Alice"],
        [SEED_B, "Bob"],
      ]),
      trackedPuuids: new Set([SEED_A, SEED_B]),
      topN: 10,
    });

    expect(suggestions.map((s) => s.riotId)).toEqual([
      "Mutual#NA1",
      "DuoOnly#NA1",
    ]);
    expect(suggestions[0]).toMatchObject({
      puuid: MUTUAL,
      suggestedAlias: "Mutual",
      gamesTogether: 2,
      sharedWithCount: 2,
      sharedWithAliases: ["Alice", "Bob"],
    });
    expect(suggestions[1]).toMatchObject({
      puuid: DUO_ONLY,
      suggestedAlias: "DuoOnly",
      gamesTogether: 2,
      sharedWithCount: 1,
      sharedWithAliases: ["Alice"],
    });
  });

  test("excludes custom lobbies, bots, invalid Riot IDs, and already-tracked guild PUUIDs", async () => {
    const base = await loadMatchTemplate();
    const rounds = [
      {
        region: REGION,
        summary: summarizeRawMatch(
          buildMatchFixture(
            base,
            matchId(10),
            [
              { puuid: SEED_A, team: 100, name: "Alice" },
              { puuid: MUTUAL, team: 100, name: "Mutual" },
            ],
            { isCustom: true },
          ),
        ),
      },
      {
        region: REGION,
        summary: summarizeRawMatch(
          buildMatchFixture(base, matchId(11), [
            { puuid: SEED_A, team: 100, name: "Alice" },
            { puuid: TRACKED, team: 100, name: "Tracked" },
            { puuid: null, team: 100, name: "Bot", tag: "NA1" },
            { puuid: puuid("bad-tag"), team: 100, name: "NoTag", tag: "" },
            { puuid: RANDO, team: 100, name: "ValidFriend", tag: "NA1" },
            { puuid: puuid("enemy"), team: 200, name: "Enemy", tag: "NA1" },
          ]),
        ),
      },
    ];

    const suggestions = aggregateSocialGraph({
      rounds,
      seedPuuids: new Set([SEED_A]),
      seedAliases: new Map([[SEED_A, "Alice"]]),
      trackedPuuids: new Set([SEED_A, TRACKED]),
      topN: 10,
    });

    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.riotId).toBe("ValidFriend#NA1");
    expect(suggestions[0]?.suggestedAlias).toBe("ValidFriend");
  });
});

describe("expandSocialGraph", () => {
  test("deduplicates shared matches across seeds, honors seenMatchIds, hits cache & S3 before Riot, and enforces maxNewRiotFetches", async () => {
    const base = await loadMatchTemplate();
    const mSeen = matchId(1);
    const mCached = matchId(2);
    const mS3 = matchId(3);
    const mRiot1 = matchId(4);
    const mRiot2 = matchId(5);
    const mOverBudget = matchId(6);

    const cache = createParticipantCache({ ttlMs: 30 * 60 * 1000 });
    cache.set(
      summarizeRawMatch(
        buildMatchFixture(
          base,
          mCached,
          [
            { puuid: SEED_A, team: 100, name: "Alice" },
            { puuid: SEED_B, team: 100, name: "Bob" },
            { puuid: MUTUAL, team: 100, name: "Mutual" },
          ],
          { endedAt: 5000 },
        ),
      ),
    );

    const s3Summary = summarizeRawMatch(
      buildMatchFixture(
        base,
        mS3,
        [
          { puuid: SEED_A, team: 100, name: "Alice" },
          { puuid: MUTUAL, team: 100, name: "Mutual" },
        ],
        { endedAt: 6000 },
      ),
    );

    const fetchMatchFromRiot = vi.fn((id: RiotMatchId) =>
      Promise.resolve<RawMatch | undefined>(
        buildMatchFixture(
          base,
          id,
          [
            { puuid: SEED_B, team: 100, name: "Bob" },
            { puuid: DUO_ONLY, team: 100, name: "DuoOnly" },
          ],
          { endedAt: 7000 },
        ),
      ),
    );

    const readMatchesFromS3 = vi.fn((ids: readonly RiotMatchId[]) =>
      Promise.resolve(new Map(ids.includes(mS3) ? [[mS3, s3Summary]] : [])),
    );

    const deps: SocialGraphDeps = {
      cache,
      loadTrackedAccounts: () =>
        Promise.resolve([
          { puuid: SEED_A, alias: "Alice" },
          { puuid: SEED_B, alias: "Bob" },
        ]),
      // Both seeds share mSeen, mCached, and mRiot1 — none should be fetched twice.
      getSeedMatchIds: (seed) =>
        Promise.resolve(
          seed.puuid === SEED_A
            ? [mSeen, mCached, mS3, mRiot1]
            : [mSeen, mCached, mRiot1, mRiot2, mOverBudget],
        ),
      getClientRounds: () => Promise.resolve([]),
      readMatchesFromS3,
      fetchMatchFromRiot,
    };

    const result = await expandSocialGraph(
      {
        guildId: GUILD_ID,
        seedAccounts: [
          { puuid: SEED_A, region: REGION },
          { puuid: SEED_B, region: REGION },
        ],
        seenMatchIds: [mSeen],
        matchCountPerSeed: 50,
        maxNewRiotFetches: 2,
        topN: 15,
      },
      deps,
    );

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") throw new Error("expected ok");

    // mSeen skipped, mCached served from memory, mS3 served from S3,
    // mRiot1 + mRiot2 fetched from Riot (2), mOverBudget cut by cap.
    expect(readMatchesFromS3).toHaveBeenCalledWith([
      mS3,
      mRiot1,
      mRiot2,
      mOverBudget,
    ]);
    expect(fetchMatchFromRiot).toHaveBeenCalledTimes(2);
    expect(result.newRiotFetches).toBe(2);
    expect(result.budgetExhausted).toBe(true);
    expect(result.scannedMatchIds).toHaveLength(4);
    expect(result.scannedMatchIds).not.toContain(mSeen);
    expect(result.scannedMatchIds).not.toContain(mOverBudget);
    // Riot results were cached for subsequent hops.
    expect(cache.get(mRiot1)).toBeDefined();
    expect(cache.get(mS3)).toBeDefined();
    // Mutual friend (2 games, 2 seeds) ranks above DuoOnly (2 games, 1 seed).
    expect(result.suggestions.map((s) => s.riotId)).toEqual([
      "Mutual#NA1",
      "DuoOnly#NA1",
    ]);
  });

  test("returns riot-unavailable when Riot match-list fails for every seed", async () => {
    const deps: SocialGraphDeps = {
      cache: createParticipantCache(),
      loadTrackedAccounts: () => Promise.resolve([]),
      getSeedMatchIds: () => Promise.resolve(undefined),
      getClientRounds: () => Promise.resolve([]),
      readMatchesFromS3: () => Promise.resolve(new Map()),
      fetchMatchFromRiot: () => Promise.resolve(undefined),
    };

    const result = await expandSocialGraph(
      {
        guildId: GUILD_ID,
        seedAccounts: [{ puuid: SEED_A, region: REGION }],
      },
      deps,
    );
    expect(result).toEqual({ kind: "riot-unavailable" });
  });
});

describe("mergeSocialGraphSuggestions", () => {
  test("combines disjoint hops and floats newly-mutual friends to the top", () => {
    const hop1 = [
      {
        puuid: MUTUAL,
        gameName: "Mutual",
        tagLine: "NA1",
        riotId: "Mutual#NA1",
        suggestedAlias: "Mutual",
        region: REGION,
        gamesTogether: 2,
        sharedWithCount: 1,
        sharedWithAliases: ["Alice"],
        lastPlayedMs: 1000,
      },
      {
        puuid: DUO_ONLY,
        gameName: "DuoOnly",
        tagLine: "NA1",
        riotId: "DuoOnly#NA1",
        suggestedAlias: "DuoOnly",
        region: REGION,
        gamesTogether: 4,
        sharedWithCount: 1,
        sharedWithAliases: ["Alice"],
        lastPlayedMs: 5000,
      },
    ];
    const hop2 = [
      {
        puuid: MUTUAL,
        gameName: "Mutual",
        tagLine: "NA1",
        riotId: "Mutual#NA1",
        suggestedAlias: "Mutual",
        region: REGION,
        gamesTogether: 2,
        sharedWithCount: 1,
        sharedWithAliases: ["Bob"],
        lastPlayedMs: 4000,
      },
    ];

    const merged = mergeSocialGraphSuggestions(
      hop1,
      hop2,
      new Set<LeaguePuuid>(),
    );
    expect(merged.map((s) => s.riotId)).toEqual(["Mutual#NA1", "DuoOnly#NA1"]);
    expect(merged[0]).toMatchObject({
      gamesTogether: 4,
      sharedWithCount: 2,
      sharedWithAliases: ["Alice", "Bob"],
      lastPlayedMs: 4000,
    });
  });
});
