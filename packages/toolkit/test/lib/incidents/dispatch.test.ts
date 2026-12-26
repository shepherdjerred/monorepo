import path from "node:path";
import { describe, expect, test } from "vitest";
import type {
  ActorInput,
  IncidentDetail,
} from "@shepherdjerred/incidents/contract";
import { resolveAutoProvider } from "#lib/incidents/auto-provider.ts";
import {
  dispatchCommander,
  type DispatchDeps,
  type DispatchLease,
} from "#lib/incidents/dispatch.ts";
import type { RecommendProviderResponse } from "#lib/incidents/recommend-provider-client.ts";
import { worktreeSlug, type SpawnRequest } from "#lib/incidents/spawn.ts";
import { memoryHandles, REPO } from "./harness.ts";

const NOW_MS = Date.parse("2026-11-26T12:00:00.000Z");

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
    resolveAutoProvider: () =>
      Promise.resolve({ provider: "codex", note: "test choice" }),
    log: (line) => {
      logs.push(line);
    },
    now: () => NOW_MS,
    ...overrides,
  };
  return { deps, spawns, updates, releases, logs };
}

const answer = (response: RecommendProviderResponse) => () =>
  Promise.resolve({ recommendProvider: () => Promise.resolve(response) });

describe("resolveAutoProvider", () => {
  test("takes the provider with the best remaining usage", async () => {
    await expect(
      resolveAutoProvider(
        answer({
          provider: "grok",
          reason: "highest_ranked_provider",
          remainingPct: 99.8,
        }),
      ),
    ).resolves.toEqual({
      provider: "grok",
      note: "chosen by remaining usage with 100% left",
    });
  });

  test.each([
    {
      reason: "all_providers_exhausted",
      note: "default provider, because every provider is out of quota",
    },
    {
      reason: "usage_unavailable",
      note: "default provider, because usage could not be read",
    },
  ])("falls back and says why on $reason", async ({ reason, note }) => {
    await expect(
      resolveAutoProvider(
        answer({ provider: null, reason, remainingPct: null }),
      ),
    ).resolves.toEqual({ provider: "antigravity", note });
  });

  test("falls back when the agents service is unreachable", async () => {
    await expect(
      resolveAutoProvider(() => Promise.reject(new Error("offline"))),
    ).resolves.toEqual({
      provider: "antigravity",
      note: "default provider, because usage could not be read: offline",
    });
  });
});

describe("dispatchCommander", () => {
  test("resolves auto and records provider auto -> <resolved> on the timeline", async () => {
    const { deps, spawns, updates, logs } = makeDeps();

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
    expect(updates[0]).toContain("(provider auto -> codex, test choice;");
    expect(logs[0]).toContain("(provider auto -> codex, test choice)");
  });

  test("keeps explicit providers unchanged without invoking auto resolution", async () => {
    let called = false;
    const { deps, spawns, updates } = makeDeps({
      resolveAutoProvider: () => {
        called = true;
        return Promise.resolve({ provider: "codex", note: "unused" });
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
