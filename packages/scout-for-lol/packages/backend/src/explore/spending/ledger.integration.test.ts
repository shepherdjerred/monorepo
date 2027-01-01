import { beforeEach, afterAll, expect, test } from "vitest";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";
import {
  reserveExploreAudio,
  releaseExploreAudio,
  settleExploreAudio,
  reserveExploreCall,
  settleExploreCall,
  ExploreBudgetError,
} from "./ledger.ts";
import { ExploreSpendPolicySchema } from "@shepherdjerred/feature-flags/flag-value-settings.ts";
import { EXPLORE_MAX_PROVIDER_INPUT_BOUND } from "./input-bound.ts";

const db = createTestDatabase("explore-spending");
const base = {
  ownerId: testScoutUserId(testAccountId("9001")),
  pool: "server",
  runId: "turn-one",
  model: "gpt-6.1-sol",
  inputBound: 1000,
  maxOutputTokens: 1000,
  now: new Date("2026-10-03T00:00:00Z"),
} as const;
beforeEach(async () => {
  await db.prisma.exploreSpend.deleteMany();
});
afterAll(async () => {
  await dropTestDatabase(db.prisma, db.dbPath);
});

test("reserves before a call and settles cached input plus total reasoning output once", async () => {
  const held = await reserveExploreCall(base, db.prisma);
  expect(held.amount).toBe(75_000);
  await settleExploreCall(
    held,
    {
      inputTokens: { total: 1000, cacheRead: 500, cacheWrite: 100 },
      outputTokens: { total: 200, reasoning: 150 },
    },
    "response-one",
    db.prisma,
  );
  const row = await db.prisma.exploreSpend.findUniqueOrThrow({
    where: { id: held.id },
  });
  expect(row.budgetMicros).toBe(18_600);
  expect(row.state).toBe("settled");
  expect(row.responseId).toBe("response-one");
  await settleExploreCall(
    held,
    { inputTokens: { total: 10 }, outputTokens: { total: 10 } },
    undefined,
    db.prisma,
  );
  const settled = await db.prisma.exploreSpend.findUniqueOrThrow({
    where: { id: held.id },
  });
  expect(settled.budgetMicros).toBe(18_600);
});

test("ambiguous usage retains the full durable hold", async () => {
  const held = await reserveExploreCall(base, db.prisma);
  await settleExploreCall(
    held,
    { inputTokens: { total: null } },
    undefined,
    db.prisma,
  );
  const row = await db.prisma.exploreSpend.findUniqueOrThrow({
    where: { id: held.id },
  });
  expect(row.state).toBe("held");
  expect(row.budgetMicros).toBe(held.amount);
});

test("concurrent processes cannot reserve the same last allowance", async () => {
  const policy = {
    globalMonthlyMicros: 45_000,
    userMonthlyMicros: 45_000,
    turnMicros: 45_000,
  };
  const results = await Promise.allSettled([
    reserveExploreCall({ ...base, policy }, db.prisma),
    reserveExploreCall({ ...base, runId: "turn-two", policy }, db.prisma),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toHaveLength(
    1,
  );
  const total = await db.prisma.exploreSpend.aggregate({
    _sum: { budgetMicros: true },
  });
  expect(total._sum.budgetMicros).toBeLessThanOrEqual(45_000);
});

test("UTC month rollover grants a new monthly allowance but keeps the turn ceiling", async () => {
  const policy = {
    globalMonthlyMicros: 37_500,
    userMonthlyMicros: 37_500,
    turnMicros: 37_500,
  };
  await reserveExploreCall(
    { ...base, policy, now: new Date("2026-10-31T23:59:59.999Z") },
    db.prisma,
  );
  await expect(
    reserveExploreCall({ ...base, policy, runId: "another" }, db.prisma),
  ).rejects.toBeInstanceOf(ExploreBudgetError);
  await expect(
    reserveExploreCall(
      { ...base, policy, now: new Date("2026-11-01T00:00:00Z") },
      db.prisma,
    ),
  ).rejects.toBeInstanceOf(ExploreBudgetError);
  await expect(
    reserveExploreCall(
      {
        ...base,
        policy,
        runId: "november",
        now: new Date("2026-11-01T00:00:00Z"),
      },
      db.prisma,
    ),
  ).resolves.toHaveProperty("amount", 37_500);
});

test("zero disables calls and invalid or expanded policies fail validation", async () => {
  expect(
    ExploreSpendPolicySchema.safeParse({
      globalMonthlyMicros: 80_000_001,
      userMonthlyMicros: 1,
      turnMicros: 1,
    }).success,
  ).toBe(false);
  await expect(
    reserveExploreCall(
      {
        ...base,
        policy: { globalMonthlyMicros: 0, userMonthlyMicros: 0, turnMicros: 0 },
      },
      db.prisma,
    ),
  ).rejects.toMatchObject({ reason: "allowance" });
  await expect(
    reserveExploreCall(
      { ...base, inputBound: EXPLORE_MAX_PROVIDER_INPUT_BOUND + 1 },
      db.prisma,
    ),
  ).rejects.toMatchObject({
    name: "ExploreBudgetError",
    reason: "input_limit",
  });
  expect(await db.prisma.exploreSpend.count()).toBe(0);
});

test("audio is held before the provider, refused past the allowance, and settled or released", async () => {
  const policy = ExploreSpendPolicySchema.parse({
    globalMonthlyMicros: 100,
    userMonthlyMicros: 100,
    turnMicros: 100,
  });
  const audio = {
    ownerId: base.ownerId,
    pool: "server",
    model: "gpt-4o-transcribe",
    audioMs: 600_000,
    policy,
    now: base.now,
  } as const;
  // 10 minutes of transcription is 60_000 micros; the allowance is 100.
  await expect(
    reserveExploreAudio({ ...audio, runId: "a" }, db.prisma),
  ).rejects.toBeInstanceOf(ExploreBudgetError);
  expect(await db.prisma.exploreSpend.count()).toBe(0);

  const first = await reserveExploreAudio(
    { ...audio, runId: "a", audioMs: 600 },
    db.prisma,
  );
  expect(first.amount).toBe(60);
  await expect(
    reserveExploreAudio({ ...audio, runId: "b", audioMs: 600 }, db.prisma),
  ).rejects.toBeInstanceOf(ExploreBudgetError);

  await settleExploreAudio(first, { audioMs: 300, runId: "run-1" }, db.prisma);
  const settled = await db.prisma.exploreSpend.findUniqueOrThrow({
    where: { id: first.id },
  });
  expect(settled).toMatchObject({
    state: "settled",
    runId: "run-1",
    budgetMicros: 30,
  });

  const second = await reserveExploreAudio(
    { ...audio, runId: "b", audioMs: 600 },
    db.prisma,
  );
  await releaseExploreAudio(second, db.prisma);
  expect(await db.prisma.exploreSpend.count()).toBe(1);
});

/** One call that costs exactly 37,500 micros on the base model. */
const ONE_CALL = 37_500;
const SOLO_BASE = {
  ...base,
  pool: "solo",
  policy: {
    globalMonthlyMicros: ONE_CALL * 2,
    userMonthlyMicros: ONE_CALL,
    turnMicros: ONE_CALL,
  },
} as const;
const SERVER_BASE = {
  ...base,
  policy: {
    globalMonthlyMicros: ONE_CALL * 4,
    userMonthlyMicros: ONE_CALL * 3,
    turnMicros: ONE_CALL,
  },
} as const;

function person(id: string) {
  return testScoutUserId(testAccountId(id));
}

function won(results: readonly PromiseSettledResult<unknown>[]): number {
  return results.filter((result) => result.status === "fulfilled").length;
}

async function spentIn(pool: "server" | "solo"): Promise<number> {
  const total = await db.prisma.exploreSpend.aggregate({
    where: { pool },
    _sum: { budgetMicros: true },
  });
  return total._sum.budgetMicros ?? 0;
}

test("concurrent people with no server stop at their own pool and leave the servers' whole", async () => {
  const solo = Array.from({ length: 6 }, (_, index) =>
    reserveExploreCall(
      {
        ...SOLO_BASE,
        ownerId: person(`91${index.toString()}`),
        runId: `solo-${index.toString()}`,
      },
      db.prisma,
    ),
  );
  const server = Array.from({ length: 6 }, (_, index) =>
    reserveExploreCall(
      {
        ...SERVER_BASE,
        ownerId: person(`92${index.toString()}`),
        runId: `server-${index.toString()}`,
      },
      db.prisma,
    ),
  );
  const [soloResults, serverResults] = await Promise.all([
    Promise.allSettled(solo),
    Promise.allSettled(server),
  ]);
  expect(won(soloResults)).toBe(2);
  expect(won(serverResults)).toBe(4);
  expect(await spentIn("solo")).toBe(ONE_CALL * 2);
  expect(await spentIn("server")).toBe(ONE_CALL * 4);
});

test("an exhausted server pool leaves the solo pool open, audio included", async () => {
  await db.prisma.exploreSpend.create({
    data: {
      runId: "server-full",
      ownerId: person("9301"),
      model: "gpt-6-luna",
      month: "2026-10",
      reservedMicros: SERVER_BASE.policy.globalMonthlyMicros,
      budgetMicros: SERVER_BASE.policy.globalMonthlyMicros,
    },
  });
  await expect(
    reserveExploreCall({ ...SERVER_BASE, ownerId: person("9302") }, db.prisma),
  ).rejects.toMatchObject({ reason: "allowance" });
  const audio = await reserveExploreAudio(
    {
      ownerId: person("9303"),
      runId: "solo-audio",
      pool: "solo",
      model: "gpt-4o-transcribe",
      audioMs: 60_000,
      policy: SOLO_BASE.policy,
      now: base.now,
    },
    db.prisma,
  );
  const row = await db.prisma.exploreSpend.findUniqueOrThrow({
    where: { id: audio.id },
  });
  expect(row.pool).toBe("solo");
});

test("leaving a server mid-month does not add the solo limit to what was spent", async () => {
  await reserveExploreCall({ ...SERVER_BASE, runId: "in-server" }, db.prisma);
  // Their solo cap is one call, and they have already spent that much.
  await expect(
    reserveExploreCall({ ...SOLO_BASE, runId: "after-leaving" }, db.prisma),
  ).rejects.toMatchObject({ reason: "allowance" });
});

test("joining a server mid-month counts what was spent before it", async () => {
  await reserveExploreCall(
    { ...SOLO_BASE, runId: "before-joining" },
    db.prisma,
  );
  const joined = await Promise.allSettled(
    [1, 2, 3].map((call) =>
      reserveExploreCall(
        { ...SERVER_BASE, runId: `joined-${call.toString()}` },
        db.prisma,
      ),
    ),
  );
  // Three calls is the server cap, and one is already gone.
  expect(joined.filter((result) => result.status === "fulfilled")).toHaveLength(
    2,
  );
});

test("someone switching back and forth at once cannot get both limits", async () => {
  const both = await Promise.allSettled([
    reserveExploreCall({ ...SOLO_BASE, runId: "race-solo-1" }, db.prisma),
    reserveExploreCall({ ...SERVER_BASE, runId: "race-server-1" }, db.prisma),
    reserveExploreCall({ ...SOLO_BASE, runId: "race-solo-2" }, db.prisma),
    reserveExploreCall({ ...SERVER_BASE, runId: "race-server-2" }, db.prisma),
    reserveExploreCall({ ...SERVER_BASE, runId: "race-server-3" }, db.prisma),
    reserveExploreCall({ ...SERVER_BASE, runId: "race-server-4" }, db.prisma),
  ]);
  expect(
    both.filter((result) => result.status === "fulfilled").length,
  ).toBeLessThanOrEqual(3);
  expect(
    (await spentIn("solo")) + (await spentIn("server")),
  ).toBeLessThanOrEqual(SERVER_BASE.policy.userMonthlyMicros);
});
