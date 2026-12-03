import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { createScythePrismaRepo } from "#server/prisma-repo.ts";
import { cloneTestDatabase, startTestPostgres } from "#testing/postgres.ts";

let adminUrl = "";

describe("Scythe Prisma PostgreSQL repository integration", () => {
  let suite: Awaited<ReturnType<typeof cloneTestDatabase>> | undefined;

  beforeAll(async () => {
    const existing = Bun.env["SCYTHE_TEST_ADMIN_URL"]?.trim();
    if (existing !== undefined && existing.length > 0) {
      adminUrl = existing;
      return;
    }
    const cluster = await startTestPostgres();
    adminUrl = cluster.adminUrl;
    Bun.env["SCYTHE_TEST_ADMIN_URL"] = adminUrl;
  });

  beforeEach(async () => {
    suite = await cloneTestDatabase(adminUrl);
  });

  afterEach(async () => {
    if (suite !== undefined) {
      await suite.close();
      suite = undefined;
    }
  });

  afterAll(() => {
    suite = undefined;
  });

  test("persists lobby -> join -> commands -> concurrency conflict -> undo rollback -> deterministic reload", async () => {
    if (suite === undefined) {
      throw new Error("Test database not initialized");
    }
    const db = suite.database;
    const repo = createScythePrismaRepo(db);
    const aliceId = crypto.randomUUID();
    const bobId = crypto.randomUUID();

    // 1. Create LOBBY game
    const created = await repo.createGame({
      playerId: aliceId,
      hostDisplayName: "Alice",
      seed: 12_345,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: true,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Alice", faction: "polania", playerMat: "industrial" },
        {
          displayName: "Waiting",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
      startImmediately: false,
    });
    expect(created.game.status).toBe("LOBBY");

    // 2. Bob joins -> game initializes in PostgreSQL
    const joined = await repo.joinGame({
      playerId: bobId,
      inviteCode: created.game.inviteCode,
      displayName: "Bob",
    });
    expect(joined.game.status).toBe("ACTIVE");
    expect(joined.seatIndex).toBe(1);

    // 3. Alice submits CHOOSE_SECTION + reversible TOP_BOLSTER power
    const s1 = await repo.submitCommand({
      gameId: created.game.id,
      expectedVersion: joined.game.version,
      playerId: aliceId,
      hotseatSeatOverride: null,
      command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    });
    expect(s1.view.seq).toBe(1);

    // Optimistic concurrency conflict with stale expectedVersion
    await expect(
      repo.submitCommand({
        gameId: created.game.id,
        expectedVersion: joined.game.version,
        playerId: aliceId,
        hotseatSeatOverride: null,
        command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const s2 = await repo.submitCommand({
      gameId: created.game.id,
      expectedVersion: s1.summary.version,
      playerId: aliceId,
      hotseatSeatOverride: null,
      command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
    });
    expect(s2.view.seq).toBe(2);

    // 4. Step undo + Turn undo mark events as rolledBack: true in PostgreSQL
    const stepUndone = await repo.undoGame({
      gameId: created.game.id,
      expectedVersion: s2.summary.version,
      seatIndex: 0,
      mode: "step",
      playerId: aliceId,
      hotseatSeatOverride: null,
    });
    expect(stepUndone.view.seq).toBe(1);
    expect(stepUndone.view.turn.selectedSectionIndex).toBe(0);

    const undone = await repo.undoGame({
      gameId: created.game.id,
      expectedVersion: stepUndone.summary.version,
      seatIndex: 0,
      mode: "turn",
      playerId: aliceId,
      hotseatSeatOverride: null,
    });
    expect(undone.view.seq).toBe(0);
    expect(undone.view.turn.selectedSectionIndex).toBeNull();

    const dbEventsAfterUndo = await db.gameEvent.findMany({
      where: { gameId: created.game.id },
      orderBy: { seq: "asc" },
    });
    expect(dbEventsAfterUndo).toHaveLength(2);
    expect(dbEventsAfterUndo.every((ev) => ev.rolledBack)).toBe(true);

    // 5. Submitting new command after undo reuses seq = 1 cleanly
    const s1b = await repo.submitCommand({
      gameId: created.game.id,
      expectedVersion: undone.summary.version,
      playerId: aliceId,
      hotseatSeatOverride: null,
      command: { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 },
    });
    const s2b = await repo.submitCommand({
      gameId: created.game.id,
      expectedVersion: s1b.summary.version,
      playerId: aliceId,
      hotseatSeatOverride: null,
      command: { type: "TOP_BOLSTER", seatIndex: 0, choice: "power" },
    });

    // 6. Fresh repository instance reloads deterministic snapshot & replay state
    const freshRepo = createScythePrismaRepo(db);
    const reloaded = await freshRepo.getGame({
      gameId: created.game.id,
      playerId: aliceId,
      hotseatSeatOverride: null,
    });
    expect(reloaded.view?.seq).toBe(2);
    expect(reloaded.view?.players[0]?.power).toBe(s2b.view.players[0]?.power);

    const replayedAt1 = await freshRepo.getReplayState({
      gameId: created.game.id,
      targetSeq: 1,
      playerId: aliceId,
      hotseatSeatOverride: null,
    });
    expect(replayedAt1.view.seq).toBe(1);
    expect(replayedAt1.view.turn.selectedSectionIndex).toBe(0);

    const list = await freshRepo.listGames();
    expect(list.some((g) => g.id === created.game.id)).toBe(true);
  });

  test("persists AI seats, blocks manual commands on AI seats, and advances via stepAi", async () => {
    if (suite === undefined) {
      throw new Error("Test database not initialized");
    }
    const repo = createScythePrismaRepo(suite.database);
    const aliceId = crypto.randomUUID();

    const created = await repo.createGame({
      playerId: aliceId,
      hostDisplayName: "Alice",
      seed: 88,
      config: {
        playerCount: 2,
        banBrokenCombos: true,
        enableCoinAuction: false,
        allowSimultaneousOverlap: false,
        hotseatMode: false,
      },
      seats: [
        { displayName: "Alice", faction: "polania", playerMat: "industrial" },
        {
          displayName: "Bot",
          aiDifficulty: "easy",
          faction: "nordic",
          playerMat: "agricultural",
        },
      ],
      startImmediately: false,
    });
    expect(created.game.status).toBe("ACTIVE");
    expect(created.game.seats[1]?.aiDifficulty).toBe("easy");
    expect(created.game.seats[1]?.claimed).toBe(true);

    await expect(
      repo.submitCommand({
        gameId: created.game.id,
        expectedVersion: created.game.version,
        playerId: aliceId,
        hotseatSeatOverride: null,
        command: { type: "CHOOSE_SECTION", seatIndex: 1, sectionIndex: 0 },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    let ver = created.game.version;
    for (const cmd of [
      { type: "CHOOSE_SECTION", seatIndex: 0, sectionIndex: 0 } as const,
      { type: "SKIP_TOP_ROW", seatIndex: 0 } as const,
      { type: "END_TURN", seatIndex: 0 } as const,
    ]) {
      const r = await repo.submitCommand({
        gameId: created.game.id,
        expectedVersion: ver,
        playerId: aliceId,
        hotseatSeatOverride: null,
        command: cmd,
      });
      ver = r.summary.version;
    }

    const aiStep = await repo.stepAi({
      gameId: created.game.id,
      expectedVersion: ver,
    });
    expect(aiStep.stepped).toBe(true);
    expect(aiStep.view.seq).toBe(4);
    expect(aiStep.summary.version).toBe(ver + 1);
  });
});
