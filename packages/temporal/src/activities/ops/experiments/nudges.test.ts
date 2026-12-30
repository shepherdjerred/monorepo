import {
  EnqueueWakeupInputSchema,
  type EnqueueWakeupInput,
} from "@shepherdjerred/agent-identity/wakeup-contract";
import type { OpsExperimentsReviewSummary } from "@shepherdjerred/ops-model/experiments.ts";
import { describe, expect, test, vi } from "vitest";
import type { HttpTarget } from "#activities/ops/agents/delivery-sync-http.ts";
import {
  experimentWakeupNumber,
  nudgeDueExperimentOwners,
  nudgeDueExperimentOwnersSafely,
} from "./nudges.ts";

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const ID_3 = "33333333-3333-4333-8333-333333333333";

function makeSummary(
  dueExperiments: OpsExperimentsReviewSummary["dueExperiments"],
): OpsExperimentsReviewSummary {
  return {
    dueCount: dueExperiments.length,
    runningCount: dueExperiments.length,
    missingEvidenceCount: dueExperiments.filter((e) => e.evidenceCount === 0)
      .length,
    dueMissingEvidenceCount: dueExperiments.filter((e) => e.evidenceCount === 0)
      .length,
    dueExperiments,
    dueTruncated: false,
  };
}

function makeFakeAgentsTarget(
  respond?: (body: EnqueueWakeupInput) => Response | Promise<Response>,
): { target: HttpTarget; calls: EnqueueWakeupInput[] } {
  const calls: EnqueueWakeupInput[] = [];
  const target: HttpTarget = {
    baseUrl: "http://agents:7410",
    token: "scheduler-token",
    signal: undefined,
    fetch: (_input, init) => {
      const raw = typeof init?.body === "string" ? init.body : "{}";
      const parsed = EnqueueWakeupInputSchema.parse(JSON.parse(raw));
      calls.push(parsed);
      if (respond !== undefined) return Promise.resolve(respond(parsed));
      return Promise.resolve(
        Response.json({
          result: {
            data: {
              wakeup: null,
              created: true,
              deduplicated: false,
              suppressed: false,
              reason: null,
            },
          },
        }),
      );
    },
  };
  return { target, calls };
}

describe("due-experiment owner wakeup nudges", () => {
  test("enqueues deduplicated wakeups for agent owners, skips human owners, and caches per Pacific day", async () => {
    const summary = makeSummary([
      {
        id: ID_1,
        identifier: "EXP-14",
        title: "Turbo cache warmup",
        owner: "claude:session-1",
        reviewDate: "2026-12-29",
        evidenceCount: 0,
        lastEvidenceAt: null,
        overdueDays: 1,
      },
      {
        id: ID_2,
        identifier: "EXP-15",
        title: "Manual UI check",
        owner: "jerred",
        reviewDate: "2026-12-30",
        evidenceCount: 1,
        lastEvidenceAt: "2026-12-29T12:00:00Z",
        overdueDays: 0,
      },
      {
        id: ID_3,
        title: "Legacy UUID experiment",
        owner: "codex:worker-2",
        reviewDate: "2026-12-30",
        evidenceCount: 2,
        lastEvidenceAt: "2026-12-29T13:00:00Z",
        overdueDays: 0,
      },
    ]);
    const seenByDay = new Map<string, string>();
    const { target, calls } = makeFakeAgentsTarget();

    const first = await nudgeDueExperimentOwners({
      summary,
      today: "2026-12-30",
      agentsTarget: target,
      ownerWakeupEnabled: true,
      seenByDay,
    });
    expect(first).toEqual({
      enabled: true,
      scanned: 3,
      enqueued: 2,
      deduplicated: 0,
      suppressed: 0,
      cachedLocally: 0,
      nonAgentOwner: 1,
      warnings: [],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      agentKey: "claude:session-1",
      prNumber: 14,
      eventKind: "experiment-due-review",
      headSha: ID_1,
      baseSha: "due:2026-12-30",
      metadata: {
        experimentId: ID_1,
        identifier: "EXP-14",
        evidenceCount: 0,
        overdueDays: 1,
      },
    });
    expect(calls[0]?.message).toContain("0 evidence entries recorded");
    expect(calls[0]?.message).toContain("toolkit experiments handoff");
    expect(calls[1]).toMatchObject({
      agentKey: "codex:worker-2",
      prNumber: experimentWakeupNumber({ id: ID_3 }),
      eventKind: "experiment-due-review",
      headSha: ID_3,
      baseSha: "due:2026-12-30",
    });

    // Second run on the same Pacific day hits process-local cache without calling Agents API.
    const second = await nudgeDueExperimentOwners({
      summary,
      today: "2026-12-30",
      agentsTarget: target,
      ownerWakeupEnabled: true,
      seenByDay,
    });
    expect(second).toMatchObject({
      enqueued: 0,
      cachedLocally: 2,
      nonAgentOwner: 1,
    });
    expect(calls).toHaveLength(2);

    // Ownership handoff to a new agent key on the same day triggers a fresh wakeup.
    const handedOff = makeSummary([
      {
        ...summary.dueExperiments[0]!,
        owner: "claude:session-new",
      },
    ]);
    const third = await nudgeDueExperimentOwners({
      summary: handedOff,
      today: "2026-12-30",
      agentsTarget: target,
      ownerWakeupEnabled: true,
      seenByDay,
    });
    expect(third).toMatchObject({ enqueued: 1, cachedLocally: 0 });
    expect(calls).toHaveLength(3);
    expect(calls[2]?.agentKey).toBe("claude:session-new");

    // Next Pacific day prunes yesterday's cache and nudges again.
    const nextDay = await nudgeDueExperimentOwners({
      summary: handedOff,
      today: "2026-12-31",
      agentsTarget: target,
      ownerWakeupEnabled: true,
      seenByDay,
    });
    expect(nextDay).toMatchObject({ enqueued: 1, cachedLocally: 0 });
    expect(calls).toHaveLength(4);
    expect(calls[3]?.baseSha).toBe("due:2026-12-31");
  });

  test("respects ownerWakeupEnabled=false, maxNudges cap, and isolates Agents API failures", async () => {
    const summary = makeSummary([
      {
        id: ID_1,
        identifier: "EXP-1",
        title: "First",
        owner: "claude:a",
        reviewDate: "2026-12-30",
        evidenceCount: 0,
        lastEvidenceAt: null,
        overdueDays: 0,
      },
      {
        id: ID_2,
        identifier: "EXP-2",
        title: "Second",
        owner: "claude:b",
        reviewDate: "2026-12-30",
        evidenceCount: 0,
        lastEvidenceAt: null,
        overdueDays: 0,
      },
    ]);

    const disabled = makeFakeAgentsTarget();
    const disabledRes = await nudgeDueExperimentOwners({
      summary,
      today: "2026-12-30",
      agentsTarget: disabled.target,
      ownerWakeupEnabled: false,
    });
    expect(disabledRes.enabled).toBe(false);
    expect(disabled.calls).toHaveLength(0);

    const capped = makeFakeAgentsTarget();
    const cappedRes = await nudgeDueExperimentOwners({
      summary,
      today: "2026-12-30",
      agentsTarget: capped.target,
      ownerWakeupEnabled: true,
      maxNudges: 1,
    });
    expect(cappedRes).toMatchObject({ scanned: 1, enqueued: 1 });
    expect(capped.calls).toHaveLength(1);

    const logged: unknown[] = [];
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation((entry: unknown) => {
        logged.push(entry);
      });
    try {
      const failing = makeFakeAgentsTarget(
        () => new Response("unavailable", { status: 503 }),
      );
      const safe = await nudgeDueExperimentOwnersSafely({
        summary,
        today: "2026-12-30",
        agentsTarget: failing.target,
        ownerWakeupEnabled: true,
      });
      expect(safe?.warnings).toHaveLength(2);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(logged).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
