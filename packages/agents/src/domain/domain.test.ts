import { describe, expect, it } from "vitest";
import {
  cocoaSeconds,
  computeRankingSnapshots,
  evaluatePriorityDelete,
  evaluatePriorityPut,
  shouldImportPriority,
  validatePublicationClock,
} from "#domain/brim.ts";
import {
  detectMaterialChanges,
  extractMaterialState,
} from "#domain/snapshot.ts";
import { isAgentStale } from "#domain/staleness.ts";
import { parseAgentTarget } from "#domain/target.ts";

describe("parseAgentTarget", () => {
  it("parses tracker issues, forum posts, and incidents", () => {
    expect(parseAgentTarget("AI-412")).toEqual({
      kind: "tracker_issue",
      refId: "AI-412",
    });
    expect(parseAgentTarget("sj-88")).toEqual({
      kind: "tracker_issue",
      refId: "SJ-88",
    });
    expect(parseAgentTarget("FM-310")).toEqual({
      kind: "forum_post",
      refId: "FM-310",
    });
    expect(parseAgentTarget("inc-14")).toEqual({
      kind: "incident",
      refId: "INC-14",
    });
  });

  it("parses PR targets in full and short forms", () => {
    expect(parseAgentTarget("shepherdjerred/monorepo#5201")).toEqual({
      kind: "pr",
      refId: "shepherdjerred/monorepo#5201",
      repo: "shepherdjerred/monorepo",
      prNumber: 5201,
    });
    expect(parseAgentTarget("#5201")).toEqual({
      kind: "pr",
      refId: "#5201",
      repo: null,
      prNumber: 5201,
    });
  });

  it("parses Herdr addresses, worktrees, agent keys, and free-text queries without ambiguity", () => {
    expect(parseAgentTarget("hc://macbook/t12")).toEqual({
      kind: "hc_address",
      hcAddress: "hc://macbook/t12",
      coreId: "macbook",
      terminalId: "t12",
    });
    expect(parseAgentTarget("karpathy/t4")).toEqual({
      kind: "hc_address",
      hcAddress: "karpathy/t4",
      coreId: "karpathy",
      terminalId: "t4",
    });
    expect(
      parseAgentTarget("macbook:/Users/jerred/.herdr/worktrees/monorepo/a"),
    ).toEqual({
      kind: "worktree",
      hostname: "macbook",
      path: "/Users/jerred/.herdr/worktrees/monorepo/a",
    });
    expect(parseAgentTarget("claude-code:sess-123")).toEqual({
      kind: "agent_key",
      agentKey: "claude-code:sess-123",
    });
    expect(parseAgentTarget("registry coordinator")).toEqual({
      kind: "query",
      query: "registry coordinator",
    });
  });
});

describe("detectMaterialChanges", () => {
  const base = extractMaterialState({
    status: "active",
    terminalState: "running",
    model: "claude-opus-4-6",
    effort: "high",
    herdrCoreId: "macbook",
    hcTerminal: "t12",
    hcAddress: "hc://macbook/t12",
    herdrSpace: "sp-1",
    herdrSpaceName: "monorepo",
    herdrTab: "tab-1",
    herdrTabName: "Main",
    herdrPane: "pane-1",
    metadata: { branch: "main", worktree: "/repo" },
  });

  it("emits registered on initial creation and no-ops when unchanged", () => {
    const initial = detectMaterialChanges(null, base);
    expect(initial.changed).toBe(true);
    expect(initial.eventKind).toBe("registered");

    const unchanged = detectMaterialChanges(base, { ...base });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.eventKind).toBeNull();
  });

  it("classifies metadata, status, combined, stale, and ended transitions", () => {
    expect(
      detectMaterialChanges(base, { ...base, model: "gpt-5.4", branch: "feat" })
        .eventKind,
    ).toBe("metadata_changed");

    expect(
      detectMaterialChanges(base, { ...base, status: "blocked" }).eventKind,
    ).toBe("status_changed");

    expect(
      detectMaterialChanges(base, {
        ...base,
        status: "idle",
        effort: "medium",
      }).eventKind,
    ).toBe("state_changed");

    expect(
      detectMaterialChanges(base, { ...base, status: "stale" }).eventKind,
    ).toBe("stale");

    expect(
      detectMaterialChanges(base, { ...base, status: "ended" }).eventKind,
    ).toBe("ended");
  });
});

describe("staleness and Brim domain rules", () => {
  const t0 = new Date("2026-12-06T20:00:00.000Z");

  it("marks only live agents past threshold as stale", () => {
    const oldBeat = new Date(t0.getTime() - 301_000);
    const recentBeat = new Date(t0.getTime() - 60_000);
    expect(
      isAgentStale({ status: "active", lastHeartbeatAt: oldBeat }, t0),
    ).toBe(true);
    expect(
      isAgentStale({ status: "active", lastHeartbeatAt: recentBeat }, t0),
    ).toBe(false);
    expect(
      isAgentStale({ status: "ended", lastHeartbeatAt: oldBeat }, t0),
    ).toBe(false);
  });

  it("enforces optimistic concurrency and idempotency on HerdrPriority", () => {
    const target = { coreId: "macbook", terminalId: "t1" };
    const first = evaluatePriorityPut(
      target,
      null,
      { priority: "p0", title: "Work" },
      t0,
    );
    expect(first.kind).toBe("write");
    if (first.kind !== "write") throw new Error("expected write");

    // Idempotent repeat
    const repeat = evaluatePriorityPut(
      target,
      first.next,
      { priority: "p0", title: "Work" },
      t0,
    );
    expect(repeat.kind).toBe("noop");
    expect(repeat.applied).toBe(true);

    // Revision mismatch -> conflict
    const conflict = evaluatePriorityPut(
      target,
      first.next,
      { priority: "p1", expectedRevision: 0 },
      t0,
    );
    expect(conflict.kind).toBe("conflict");
    expect(conflict.applied).toBe(false);

    // End terminal -> subsequent put conflicts
    const deleted = evaluatePriorityDelete(
      target,
      first.next,
      { ended: true, expectedRevision: 1 },
      t0,
    );
    expect(deleted.kind).toBe("write");
    if (deleted.kind !== "write") throw new Error("expected write");
    const afterEnd = evaluatePriorityPut(
      target,
      deleted.next,
      { priority: "p2" },
      t0,
    );
    expect(afterEnd.applied).toBe(false);
  });

  it("applies import precedence and clock skew validation", () => {
    expect(shouldImportPriority(null, "other")).toBe(true);
    expect(shouldImportPriority("other", "macbook")).toBe(true);
    expect(shouldImportPriority("macbook", "other")).toBe(false);
    expect(shouldImportPriority("user", "macbook")).toBe(false);

    const future = cocoaSeconds(t0) + 120;
    expect(
      validatePublicationClock(
        {
          version: 1,
          collectedAt: future,
          quotas: [],
          billing: [],
          quotaHistory: [],
        },
        t0,
      ),
    ).not.toBeNull();

    const nowCocoa = cocoaSeconds(t0);
    const ranked = computeRankingSnapshots(
      [
        {
          provider: "codex",
          status: "current",
          snapshot: {
            provider: "codex",
            sourceTimestamp: nowCocoa,
            windows: [
              {
                id: "5h",
                label: "5h",
                kind: { rolling: { durationSeconds: 18_000 } },
                usedPercent: 45,
                resetAt: nowCocoa + 600,
                sourceTimestamp: nowCocoa,
              },
            ],
          },
        },
      ],
      t0,
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.freshness).toBeUndefined();
  });
});
