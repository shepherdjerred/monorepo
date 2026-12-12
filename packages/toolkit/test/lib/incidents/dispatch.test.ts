import path from "node:path";
import { describe, expect, test } from "vitest";
import type {
  ActorInput,
  IncidentDetail,
} from "@shepherdjerred/incidents/contract";
import {
  COCOA_EPOCH_OFFSET_SECONDS,
  SnapshotCacheMissingError,
  type UsageSnapshot,
  type UsageWindow,
} from "#lib/brim/cache.ts";
import { BrimServiceUnavailableError } from "#lib/brim/shared.ts";
import {
  AUTO_PROVIDER_FALLBACK,
  dispatchCommander,
  resolveAutoProvider,
  type DispatchDeps,
  type DispatchLease,
} from "#lib/incidents/dispatch.ts";
import { worktreeSlug, type SpawnRequest } from "#lib/incidents/spawn.ts";
import { memoryHandles, REPO } from "./harness.ts";

const NOW_MS = Date.parse("2026-11-26T12:00:00.000Z");
const NOW_COCOA = NOW_MS / 1000 - COCOA_EPOCH_OFFSET_SECONDS;

function window(
  label: string,
  kind: Record<string, unknown>,
  usedPercent: number,
  resetInSeconds = 86_400,
): UsageWindow {
  return {
    id: `${label}-${String(usedPercent)}`,
    label,
    kind,
    usedPercent,
    resetAt: NOW_COCOA + resetInSeconds,
    sourceTimestamp: NOW_COCOA - 30,
  };
}

function snapshot(
  provider: string,
  windows: UsageWindow[],
  freshness?: Record<string, unknown>,
): UsageSnapshot {
  return {
    provider,
    windows,
    sourceTimestamp: NOW_COCOA - 30,
    ...(freshness === undefined ? {} : { freshness }),
  };
}

const ACTOR: ActorInput = {
  key: "claude-code:waiter",
  kind: "agent",
  name: "claude-code",
};

const DETAIL: IncidentDetail = {
  id: "00000000-0000-4000-8000-000000000050",
  number: 50,
  identifier: "INC-50",
  kind: "incident",
  title: "Main CI is red",
  severity: "sev2",
  status: "investigating",
  systems: ["main-ci"],
  components: [],
  source: "manual",
  command: {
    state: "dispatching",
    commander: null,
    dispatcher: null,
    leaseExpiresAt: "2026-11-26T12:10:00.000Z",
    takeoverEligibleAt: "2026-11-26T12:00:00.000Z",
  },
  affectedCount: 1,
  firingSignals: 1,
  declaredAt: "2026-11-26T11:50:00.000Z",
  updatedAt: "2026-11-26T12:00:00.000Z",
  resolvedAt: null,
  scheduledStart: null,
  scheduledEnd: null,
  revision: 4,
  url: "https://hub.example.ts.net/incidents/INC-50",
  summary: "",
  impact: null,
  exitCondition: "Main CI is green.",
  suspect: null,
  creator: null,
  resolutionNote: null,
  mitigatedAt: null,
  affected: [],
  links: [],
  signals: [],
  timeline: [],
};

function makeLease(provider: string): DispatchLease {
  return {
    outcome: "dispatching",
    incident: DETAIL,
    dispatchToken: "secret-dispatch-token-0001",
    leaseExpiresAt: "2026-11-26T12:10:00.000Z",
    provider,
  };
}

function makeDeps(overrides: Partial<DispatchDeps> = {}) {
  const spawns: SpawnRequest[] = [];
  const updates: string[] = [];
  const releases: string[] = [];
  const logs: string[] = [];
  const { handles } = memoryHandles();
  const deps: DispatchDeps = {
    api: {
      byRef: () => Promise.resolve(DETAIL),
      postUpdate: (input) => {
        updates.push(input.body);
        return Promise.resolve(DETAIL);
      },
      releaseDispatch: (input) => {
        releases.push(input.reason);
        return Promise.resolve(DETAIL);
      },
    },
    actor: ACTOR,
    spawner: (request) => {
      spawns.push(request);
      return Promise.resolve({ ok: true });
    },
    spawnerName: "herdr-new-worktree",
    spawnMachine: null,
    repo: () => REPO,
    handles,
    hubUrl: null,
    log: (line) => {
      logs.push(line);
    },
    now: () => NOW_MS,
    ...overrides,
  };
  return { deps, spawns, updates, releases, logs };
}

describe("resolveAutoProvider", () => {
  test("prefers eligible flagship providers over a roomier alternative", async () => {
    const snapshots = [
      snapshot("codex", [window("Weekly", { weekly: {} }, 80)]),
      snapshot("cursor", [window("Monthly", { monthly: {} }, 5)]),
    ];
    await expect(
      resolveAutoProvider({
        loadSnapshots: () => Promise.resolve(snapshots),
        nowMs: () => NOW_MS,
      }),
    ).resolves.toBe("codex");
  });

  test("uses the tightest short or long quota window for eligibility", async () => {
    const snapshots = [
      snapshot("codex", [
        window("5-hour", { rolling: {} }, 85),
        window("Weekly", { weekly: {} }, 10),
      ]),
      snapshot("cursor", [window("Monthly", { monthly: {} }, 30)]),
    ];
    await expect(
      resolveAutoProvider({
        loadSnapshots: () => Promise.resolve(snapshots),
        nowMs: () => NOW_MS,
      }),
    ).resolves.toBe("cursor");
  });
  test("skips 5-hour exhausted claude-code and picks the least-used available provider", async () => {
    const snapshots: UsageSnapshot[] = [
      snapshot("claude-code", [
        window("5-hour", { rolling: {} }, 95),
        window("Weekly", { weekly: {} }, 10),
      ]),
      snapshot("antigravity", [
        window("Claude 5-hour", { rolling: {} }, 20),
        window("Weekly", { weekly: {} }, 42),
      ]),
      snapshot("codex", [window("Weekly", { weekly: {} }, 14)]),
    ];

    const provider = await resolveAutoProvider({
      loadSnapshots: () => Promise.resolve(snapshots),
      nowMs: () => NOW_MS,
    });

    expect(provider).toBe("codex");
  });

  test("skips 100%-exhausted weekly budgets and stale snapshots", async () => {
    const snapshots: UsageSnapshot[] = [
      snapshot("claude-code", [
        window("5-hour", { rolling: {} }, 10),
        window("Weekly", { weekly: {} }, 100),
      ]),
      snapshot("codex", [window("Weekly", { weekly: {} }, 5)], {
        stale: { reason: "token expired" },
      }),
      snapshot("cursor", [window("Monthly", { monthly: {} }, 35)]),
    ];

    const provider = await resolveAutoProvider({
      loadSnapshots: () => Promise.resolve(snapshots),
      nowMs: () => NOW_MS,
    });

    expect(provider).toBe("cursor");
  });

  test("uses available non-weekly providers when no weekly/monthly budget is available", async () => {
    const snapshots: UsageSnapshot[] = [
      snapshot("claude-code", [
        window("5-hour", { rolling: {} }, 98),
        window("Weekly", { weekly: {} }, 50),
      ]),
      snapshot("kimi", [
        window("5-hour", { rolling: {} }, 10),
        window("Shared usage", { custom: {} }, 22),
      ]),
    ];

    const provider = await resolveAutoProvider({
      loadSnapshots: () => Promise.resolve(snapshots),
      nowMs: () => NOW_MS,
    });

    expect(provider).toBe("kimi");
  });

  test("falls back deterministically when Brim cache is missing, service is down, or all providers are exhausted", async () => {
    await expect(
      resolveAutoProvider({
        loadSnapshots: () =>
          Promise.reject(
            new SnapshotCacheMissingError("/tmp/missing/snapshots.json"),
          ),
      }),
    ).resolves.toBe(AUTO_PROVIDER_FALLBACK);

    await expect(
      resolveAutoProvider({
        loadSnapshots: () =>
          Promise.reject(
            new BrimServiceUnavailableError(
              "Brim service could not be reached",
            ),
          ),
      }),
    ).resolves.toBe(AUTO_PROVIDER_FALLBACK);

    await expect(
      resolveAutoProvider({
        loadSnapshots: () => Promise.resolve([]),
      }),
    ).resolves.toBe(AUTO_PROVIDER_FALLBACK);

    await expect(
      resolveAutoProvider({
        loadSnapshots: () =>
          Promise.resolve([
            snapshot("claude-code", [
              window("5-hour", { rolling: {} }, 100),
              window("Weekly", { weekly: {} }, 100),
            ]),
          ]),
      }),
    ).resolves.toBe(AUTO_PROVIDER_FALLBACK);
  });
});

describe("dispatchCommander", () => {
  test("resolves auto via Brim ranking and records provider auto -> <resolved> on the timeline", async () => {
    const { deps, spawns, updates, logs } = makeDeps({
      resolveAutoProvider: () => Promise.resolve("codex"),
    });

    const attempt = await dispatchCommander(deps, "INC-50", makeLease("auto"));

    expect(attempt).toMatchObject({
      outcome: "spawned",
      provider: "codex",
      error: null,
    });
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.provider).toBe("codex");
    expect(spawns[0]?.agentArgs).toEqual([
      "--model",
      "gpt-6.2-sol",
      "-c",
      'model_reasoning_effort="high"',
    ]);
    expect(updates[0]).toContain("(provider auto -> codex;");
    expect(logs[0]).toContain("(provider auto -> codex)");
  });

  test("falls back deterministically without crashing when resolveAutoProvider throws", async () => {
    const { deps, spawns, updates, logs } = makeDeps({
      resolveAutoProvider: () =>
        Promise.reject(new Error("unexpected brim cache corruption")),
    });

    const attempt = await dispatchCommander(deps, "INC-50", makeLease("auto"));

    expect(attempt).toMatchObject({
      outcome: "spawned",
      provider: AUTO_PROVIDER_FALLBACK,
      error: null,
    });
    expect(spawns[0]?.provider).toBe(AUTO_PROVIDER_FALLBACK);
    expect(updates[0]).toContain(
      `(provider auto -> ${AUTO_PROVIDER_FALLBACK};`,
    );
    expect(
      logs.some((line) => line.includes("falling back to antigravity")),
    ).toBe(true);
  });

  test("keeps explicit providers unchanged without invoking auto resolution", async () => {
    let called = false;
    const { deps, spawns, updates } = makeDeps({
      resolveAutoProvider: () => {
        called = true;
        return Promise.resolve("codex");
      },
    });

    const attempt = await dispatchCommander(
      deps,
      "INC-50",
      makeLease("claude-code"),
    );

    expect(called).toBe(false);
    expect(attempt.provider).toBe("claude-code");
    expect(spawns[0]?.provider).toBe("claude-code");
    expect(spawns[0]?.agentArgs).toEqual([
      "--model",
      "opus",
      "--effort",
      "high",
    ]);
    expect(updates[0]).toContain("(provider claude-code;");
    expect(updates[0]).not.toContain("auto ->");
  });

  test("suffixes worktree branch on re-dispatch when earlier worktree paths already exist", async () => {
    const occupiedPaths = new Set<string>([
      path.join(REPO.root, worktreeSlug("incident/inc-50")),
      path.join(REPO.root, worktreeSlug("incident/inc-50-2")),
    ]);
    const { deps, spawns } = makeDeps({
      resolveAutoProvider: () => Promise.resolve("antigravity"),
      worktreeCheck: {
        pathExists: (worktreePath) => occupiedPaths.has(worktreePath),
        branchExists: () => false,
      },
    });

    const attempt = await dispatchCommander(deps, "INC-50", makeLease("auto"));

    expect(attempt.outcome).toBe("spawned");
    expect(spawns[0]?.branch).toBe("incident/inc-50-3");
  });
});
