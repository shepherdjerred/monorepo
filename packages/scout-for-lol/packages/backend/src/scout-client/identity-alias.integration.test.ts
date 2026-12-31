import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  ScoutClientObservationBatchSchema,
} from "@scout-for-lol/data";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import { RiotHttpError } from "#src/league/api/client/errors.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { createTestScoutClientDevice } from "#src/testing/scout-client/scout-client-device.ts";
import { riotMatchWithSeats } from "#src/testing/riot-match-seats.ts";
import type { AuthenticatedScoutClient } from "./access/authentication.ts";

const { prisma } = createTestDatabase("scout-client-identity-alias");

vi.doMock("#src/database/index.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  prisma,
}));

const mocks = vi.hoisted(() => ({ byRiotId: vi.fn() }));
vi.doMock("#src/league/api/api.ts", () => ({
  riotClient: { account: { getByRiotId: mocks.byRiotId } },
}));

const { ingestObservationBatch } = await import("./ingress.ts");
const { readTimelineSelection } = await import("./canonical-match.ts");
const { drainAliasAttempts } =
  await import("./alias-attempts/identity-alias-attempts.ts");
const { learnAliasesFromRiotMatch } =
  await import("./alias-attempts/riot-match-aliases.ts");

const OWNER_DISCORD_ID = DiscordAccountIdSchema.parse("160509172704739328");
const OWNER_ID = testScoutUserId(OWNER_DISCORD_ID);
const GUILD_ID = DiscordGuildIdSchema.parse("1337623164146155593");
const SELF_UUID = "1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b";
const FRIEND_UUID = "6a7b8c9d-0e1f-4203-9405-a6b7c8d9e0f1";
const SELF_PUUID = LeaguePuuidSchema.parse("s".repeat(78));
const FRIEND_PUUID = LeaguePuuidSchema.parse("f".repeat(78));

/** What account-v1 answers for each Riot ID the client reports. */
const RIOT_ACCOUNTS = new Map([
  ["sjerred#sjerr", SELF_PUUID],
  ["Virmel#NA1", FRIEND_PUUID],
]);

let device: AuthenticatedScoutClient;
let sequence = 0;

function observation(
  kind: string,
  payload: unknown,
  extra: Record<string, unknown> = {},
) {
  sequence += 1;
  return {
    protocolVersion: 1,
    schemaVersion: 1,
    observationId: crypto.randomUUID(),
    sequence,
    capturedAt: new Date().toISOString(),
    appVersion: "0.1.0",
    kind,
    localPuuid: SELF_UUID,
    payload,
    ...extra,
  };
}

/** `/lol-summoner/v1/current-summoner`, as the client wraps it. */
function accountProfile() {
  return observation("account_profile", {
    resource: "account_profile",
    data: { puuid: SELF_UUID, gameName: "sjerred", tagLine: "sjerr" },
  });
}

/** Match history naming both players by League-client UUID. */
function matchHistory() {
  return {
    gameId: 5_653_248_720,
    participantIdentities: [
      {
        participantId: 1,
        player: {
          puuid: SELF_UUID,
          gameName: "sjerred",
          tagLine: "sjerr",
        },
      },
      {
        participantId: 2,
        player: {
          puuid: FRIEND_UUID,
          gameName: "Virmel",
          tagLine: "NA1",
        },
      },
    ],
  };
}

/** A post-game bundle whose match history names both players by UUID. */
function postGame() {
  return observation(
    "post_game",
    {
      resource: "post_game",
      data: { matchHistory: matchHistory() },
    },
    { gameId: "5653248720", platformId: "NA1" },
  );
}

/** One League-client timeline frame for participants 1 and 2. */
function timelineFrame(minute: number, events: unknown[]) {
  return {
    timestamp: minute * 60_000,
    participantFrames: Object.fromEntries(
      [1, 2].map((participantId) => [
        participantId.toString(),
        {
          participantId,
          currentGold: 500,
          totalGold: 500 + minute * 300,
          xp: minute * 400,
          level: 1 + minute,
          minionsKilled: minute * 7,
          jungleMinionsKilled: 0,
          position: { x: 1000, y: 1000 },
        },
      ]),
    ),
    events,
  };
}

/** A post-game bundle carrying the League client's timeline for the game. */
function postGameWithTimeline() {
  return observation(
    "post_game",
    {
      resource: "post_game",
      data: {
        matchHistory: {
          ...matchHistory(),
          participants: [
            { participantId: 1, teamId: 100, championId: 1 },
            { participantId: 2, teamId: 200, championId: 2 },
          ],
        },
        timeline: {
          frames: [
            timelineFrame(0, []),
            timelineFrame(1, [
              {
                type: "CHAMPION_KILL",
                timestamp: 75_000,
                killerId: 1,
                victimId: 2,
                assistingParticipantIds: [],
                position: { x: 1, y: 1 },
                buildingType: "",
                itemId: 0,
              },
            ]),
          ],
        },
      },
    },
    { gameId: "5653248720", platformId: "NA1" },
  );
}

function batch(...observations: unknown[]) {
  return ScoutClientObservationBatchSchema.parse({ observations });
}

beforeEach(async () => {
  sequence = 0;
  mocks.byRiotId.mockReset();
  mocks.byRiotId.mockImplementation(
    async (gameName: string, tagLine: string) => {
      const puuid = RIOT_ACCOUNTS.get(`${gameName}#${tagLine}`);
      if (puuid === undefined) {
        throw new RiotHttpError({
          status: 404,
          statusText: "Not Found",
          body: null,
          url: "https://americas.api.riotgames.com/riot/account/v1/accounts/by-riot-id",
          headers: new Headers(),
        });
      }
      return { puuid, gameName, tagLine };
    },
  );
  await prisma.leagueIdentityAlias.deleteMany();
  await prisma.leagueIdentityAliasAttempt.deleteMany();
  // An accepted profile projects a snapshot row that pins its observation,
  // as does a canonical selection.
  await prisma.scoutClientCanonicalMatch.deleteMany();
  await prisma.scoutClientPlayerSnapshot.deleteMany();
  await prisma.scoutClientObservation.deleteMany();
  await prisma.scoutClientDeviceVersion.deleteMany();
  await prisma.scoutClientDevice.deleteMany();
  await prisma.scoutClientPairing.deleteMany();
  await prisma.account.deleteMany();
  await prisma.player.deleteMany();
  await prisma.user.deleteMany();

  const now = new Date();
  await prisma.player.create({
    data: {
      alias: "sjerred",
      discordId: OWNER_DISCORD_ID,
      serverId: GUILD_ID,
      creatorDiscordId: OWNER_DISCORD_ID,
      createdTime: now,
      updatedTime: now,
      accounts: {
        create: {
          alias: "sjerred",
          puuid: SELF_PUUID,
          region: "AMERICA_NORTH",
          serverId: GUILD_ID,
          creatorDiscordId: OWNER_DISCORD_ID,
          createdTime: now,
          updatedTime: now,
        },
      },
    },
  });
  device = {
    deviceId: await createTestScoutClientDevice(prisma, OWNER_DISCORD_ID, {
      appVersion: "0.1.0",
    }),
    ownerId: OWNER_ID,
    ownerDiscordId: OWNER_DISCORD_ID,
    appVersion: "0.1.0",
  };
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("ingesting observations named by League-client UUID", () => {
  test("accepts them once the observer's Riot ID resolves to an owned account", async () => {
    const receipts = await ingestObservationBatch(
      device,
      batch(accountProfile(), postGame()),
    );

    expect(receipts.map((receipt) => receipt.outcome)).toEqual([
      "accepted",
      "accepted",
    ]);
    const stored = await prisma.scoutClientObservation.findMany({
      orderBy: { sequence: "asc" },
      select: {
        localPuuid: true,
        localLcuUuid: true,
        payload: true,
        rawEnvelope: true,
      },
    });
    for (const row of stored) {
      expect(row.localPuuid).toBe(SELF_PUUID);
      expect(row.localLcuUuid).toBe(SELF_UUID);
      expect(row.rawEnvelope).toMatchObject({
        source: "received",
        headers: { localPuuid: SELF_UUID },
      });
    }
    // The stored payload is the evidence, kept exactly as the client sent it.
    expect(JSON.stringify(stored[1]?.payload)).toContain(FRIEND_UUID);
  });

  test("looks a player up once, then answers from the alias", async () => {
    await ingestObservationBatch(device, batch(accountProfile()));
    await ingestObservationBatch(device, batch(accountProfile()));

    expect(mocks.byRiotId).toHaveBeenCalledTimes(1);
  });

  test("resolves the observer from a profile stored before aliases existed", async () => {
    // The beta backlog: every profile so far was quarantined, but it is still
    // stored, and the client sends its profile only when it changes.
    await prisma.scoutClientObservation.create({
      data: {
        observationId: crypto.randomUUID(),
        deviceId: device.deviceId,
        sequence: 1000n,
        capturedAt: new Date(),
        protocolVersion: 1,
        schemaVersion: 1,
        appVersion: "0.1.0",
        kind: "account_profile",
        localPuuid: SELF_UUID,
        payload: {
          resource: "account_profile",
          data: { puuid: SELF_UUID, gameName: "sjerred", tagLine: "sjerr" },
        },
        bodyDigest: "legacy",
        disposition: "QUARANTINED",
        quarantineReason: "unverified_local_puuid",
      },
    });

    const receipts = await ingestObservationBatch(
      device,
      batch(
        observation("gameflow", {
          resource: "gameflow_phase",
          data: "InProgress",
        }),
      ),
    );

    expect(receipts[0]?.outcome).toBe("accepted");
  });

  test("still quarantines an observer whose Riot ID Riot doesn't know", async () => {
    const unknown = observation("account_profile", {
      resource: "account_profile",
      data: { puuid: SELF_UUID, gameName: "nobody", tagLine: "0000" },
    });

    const receipts = await ingestObservationBatch(device, batch(unknown));

    expect(receipts[0]).toMatchObject({
      outcome: "quarantined",
      quarantineReason: "unverified_local_puuid",
    });
    expect(await prisma.leagueIdentityAlias.count()).toBe(0);
  });

  test("never accepts a Riot ID that resolves to someone else's account", async () => {
    // A client can claim any Riot ID for its UUID, but ownership is still
    // checked against the device owner's registered accounts.
    const claimed = observation("account_profile", {
      resource: "account_profile",
      data: { puuid: SELF_UUID, gameName: "Virmel", tagLine: "NA1" },
    });

    const receipts = await ingestObservationBatch(device, batch(claimed));

    expect(receipts[0]).toMatchObject({
      outcome: "quarantined",
      quarantineReason: "unverified_local_puuid",
    });
  });

  test("lets a player's own client correct an alias a forged claim taught", async () => {
    // Someone's payload claimed this UUID belongs to another Riot ID. When
    // the player's own client reports their real one, it resolves to an
    // account the device owner registered, and that verified alias wins.
    const forged = observation("account_profile", {
      resource: "account_profile",
      data: { puuid: SELF_UUID, gameName: "Virmel", tagLine: "NA1" },
    });
    await ingestObservationBatch(device, batch(forged));

    const receipts = await ingestObservationBatch(
      device,
      batch(accountProfile()),
    );

    expect(receipts[0]?.outcome).toBe("accepted");
    expect(
      await prisma.leagueIdentityAlias.findUnique({
        where: { lcuUuid: SELF_UUID },
        select: { puuid: true, ownerVerified: true },
      }),
    ).toEqual({ puuid: SELF_PUUID, ownerVerified: true });
  });

  test("does not let an unverified claim replace a verified alias", async () => {
    await ingestObservationBatch(device, batch(accountProfile()));
    const forged = observation("account_profile", {
      resource: "account_profile",
      data: { puuid: SELF_UUID, gameName: "Virmel", tagLine: "NA1" },
    });

    await ingestObservationBatch(device, batch(forged));

    expect(
      await prisma.leagueIdentityAlias.findUnique({
        where: { lcuUuid: SELF_UUID },
        select: { puuid: true },
      }),
    ).toEqual({ puuid: SELF_PUUID });
  });

  test("stores no League chat credential an older client sent", async () => {
    const withCredentials = observation(
      "post_game",
      {
        resource: "post_game",
        data: {
          endOfGame: {
            gameId: 5_653_248_720,
            multiUserChatPassword: "chat-password",
            mucJwtDto: { jwt: "header.claims.signature" },
            teams: [{ players: [{ puuid: SELF_UUID, stats: {} }] }],
          },
        },
      },
      { gameId: "5653248720", platformId: "NA1" },
    );

    const first = await ingestObservationBatch(
      device,
      batch(accountProfile(), withCredentials),
    );
    // A retry of the same observation still matches the first copy.
    const retry = await ingestObservationBatch(device, batch(withCredentials));

    expect(first.map((receipt) => receipt.outcome)).toEqual([
      "accepted",
      "accepted",
    ]);
    expect(retry[0]?.outcome).toBe("already_accepted");
    const stored = await prisma.scoutClientObservation.findFirstOrThrow({
      where: { kind: "post_game" },
      select: { payload: true },
    });
    const text = JSON.stringify(stored.payload);
    expect(text).not.toContain("chat-password");
    expect(text).not.toContain("header.claims.signature");
    expect(text).toContain(SELF_UUID);
  });

  test("survives a failed lookup and retries on the next observation", async () => {
    mocks.byRiotId.mockRejectedValueOnce(new Error("connection reset"));

    const first = await ingestObservationBatch(device, batch(accountProfile()));
    const second = await ingestObservationBatch(
      device,
      batch(accountProfile()),
    );

    expect(first[0]?.outcome).toBe("quarantined");
    expect(second[0]?.outcome).toBe("accepted");
  });
});

describe("client-sourced match timelines", () => {
  test("serves a client-sourced match's timeline in Riot identities", async () => {
    await ingestObservationBatch(
      device,
      batch(accountProfile(), postGameWithTimeline()),
    );
    await drainAliasAttempts(new Date());
    const source = await prisma.scoutClientObservation.findFirstOrThrow({
      where: { kind: "post_game" },
    });
    const riotMatchId = RiotMatchIdSchema.parse("NA1_5653248720");
    await prisma.scoutClientCanonicalMatch.create({
      data: {
        riotMatchId,
        sourceObservationId: source.observationId,
        payloadDigest: source.bodyDigest,
        selectedAt: new Date(),
      },
    });

    const selection = await readTimelineSelection(riotMatchId);

    expect(selection.source).toBe("SCOUT_CLIENT");
    const timeline =
      selection.source === "SCOUT_CLIENT" ? selection.timeline : null;
    expect(timeline?.metadata.participants).toEqual([SELF_PUUID, FRIEND_PUUID]);
    const kill = timeline?.info.frames[1]?.events[0];
    expect(kill).toMatchObject({ killerId: 1, victimId: 2 });
    expect(kill?.itemId).toBeUndefined();
  });

  test("leaves a match nobody selected from a client to Riot", async () => {
    expect(
      await readTimelineSelection(RiotMatchIdSchema.parse("NA1_5653248720")),
    ).toEqual({ source: "RIOT" });
  });
});

describe("durable alias attempts", () => {
  test("resolves only the observer inline and queues everyone else", async () => {
    await ingestObservationBatch(device, batch(accountProfile(), postGame()));

    expect(await prisma.leagueIdentityAlias.findMany()).toMatchObject([
      { lcuUuid: SELF_UUID, puuid: SELF_PUUID, source: "riot_id" },
    ]);
    expect(mocks.byRiotId).toHaveBeenCalledTimes(1);
    expect(mocks.byRiotId).toHaveBeenCalledWith(
      "sjerred",
      "sjerr",
      "AMERICAS",
      { priority: "realtime" },
    );
    const attempt = await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
      where: { lcuUuid: FRIEND_UUID },
    });
    expect(attempt).toMatchObject({
      state: "pending",
      attempts: 0,
      gameName: "Virmel",
      tagLine: "NA1",
    });
    expect(attempt.observationIds).toHaveLength(1);
  });

  test("the drain resolves a queued player and re-queues the observations that named them", async () => {
    await ingestObservationBatch(device, batch(accountProfile(), postGame()));
    const named = await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
      where: { lcuUuid: FRIEND_UUID },
    });
    await prisma.scoutClientObservation.update({
      where: { observationId: named.observationIds[0] },
      data: { recoveryComplete: true, recoveryAttemptAt: new Date() },
    });

    const made = await drainAliasAttempts(new Date());

    expect(made).toBe(1);
    expect(
      await prisma.leagueIdentityAlias.findUnique({
        where: { lcuUuid: FRIEND_UUID },
      }),
    ).toMatchObject({ puuid: FRIEND_PUUID, source: "riot_id" });
    expect(
      await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
        where: { lcuUuid: FRIEND_UUID },
      }),
    ).toMatchObject({ state: "resolved", attempts: 1 });
    expect(
      await prisma.scoutClientObservation.findUniqueOrThrow({
        where: { observationId: named.observationIds[0] },
        select: { recoveryComplete: true, recoveryAttemptAt: true },
      }),
    ).toEqual({ recoveryComplete: false, recoveryAttemptAt: new Date(0) });
  });

  test("the drain backs off a failed lookup and records the error class", async () => {
    await ingestObservationBatch(device, batch(accountProfile(), postGame()));
    mocks.byRiotId.mockRejectedValueOnce(
      new RiotHttpError({
        status: 503,
        statusText: "Unavailable",
        body: null,
        url: "https://americas.api.riotgames.com/riot/account/v1/accounts/by-riot-id",
        headers: new Headers(),
      }),
    );
    const now = new Date();

    await drainAliasAttempts(now);

    const attempt = await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
      where: { lcuUuid: FRIEND_UUID },
    });
    expect(attempt).toMatchObject({
      state: "pending",
      attempts: 1,
      lastErrorClass: "server_error",
    });
    expect(attempt.nextAttemptAt.getTime()).toBe(now.getTime() + 60_000);
    // Not due again yet.
    expect(await drainAliasAttempts(now)).toBe(0);
  });

  test("records a blank Riot ID as no_riot_id instead of dropping it", async () => {
    const blank = observation(
      "post_game",
      {
        resource: "post_game",
        data: {
          matchHistory: {
            participantIdentities: [
              {
                participantId: 2,
                player: { puuid: FRIEND_UUID, gameName: "", tagLine: "" },
              },
            ],
          },
        },
      },
      { gameId: "5653248720", platformId: "NA1" },
    );

    await ingestObservationBatch(device, batch(accountProfile(), blank));

    expect(
      await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
        where: { lcuUuid: FRIEND_UUID },
      }),
    ).toMatchObject({ state: "no_riot_id" });
    expect(await drainAliasAttempts(new Date())).toBe(0);
  });

  test("learns a client participant's alias from the Riot-published game", async () => {
    await ingestObservationBatch(
      device,
      batch(accountProfile(), postGameWithTimeline()),
    );
    const riotMatch = await riotMatchWithSeats(
      RiotMatchIdSchema.parse("NA1_5653248720"),
      [
        { participantId: 1, teamId: 100, championId: 1, puuid: SELF_PUUID },
        { participantId: 2, teamId: 200, championId: 2, puuid: FRIEND_PUUID },
      ],
    );

    expect(await learnAliasesFromRiotMatch(riotMatch)).toBe(1);

    expect(
      await prisma.leagueIdentityAlias.findUnique({
        where: { lcuUuid: FRIEND_UUID },
      }),
    ).toMatchObject({ puuid: FRIEND_PUUID, source: "riot_match" });
    // The queued lookup is moot and Riot is never asked about Virmel.
    expect(
      await prisma.leagueIdentityAliasAttempt.findUniqueOrThrow({
        where: { lcuUuid: FRIEND_UUID },
      }),
    ).toMatchObject({ state: "resolved" });
    expect(mocks.byRiotId).not.toHaveBeenCalledWith(
      "Virmel",
      "NA1",
      expect.anything(),
    );
  });
});
