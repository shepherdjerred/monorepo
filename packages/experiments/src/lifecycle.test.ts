import { describe, expect, it } from "vitest";
import {
  EXPERIMENTS_API_PATH,
  EXPERIMENTS_REVIEW_SUMMARY_PATH,
  ExperimentListSchema,
  ExperimentReviewSummarySchema,
  ExperimentSchema,
  type Experiment,
} from "./contract.ts";
import { evidenceStatsFromTimeline } from "./domain.ts";
import { ExperimentLifecycleSummary } from "./summary.ts";
import { ExperimentTestFixture } from "./test-fixture.ts";

const completePlan = {
  change: "Enable batched snapshot compression",
  hypothesis: "Reduces snapshot payload bytes by 30%",
  scope: "Ops snapshot publisher",
  successCriteria: "Payload bytes drop >= 30% with zero ingest errors",
  measurementMethod: "Compare ingest size before and after",
};

function createFixture(initialNow = "2026-12-30T18:00:00.000Z") {
  const base = ExperimentTestFixture.create(initialNow);
  const createRunning = async (
    title: string,
    options?: { owner?: string; reviewDate?: string },
  ): Promise<Experiment> => {
    const draft = await base.cmd(
      "",
      {
        title,
        owner: options?.owner ?? "claude:session-a",
        plan: completePlan,
        reviewDate: options?.reviewDate ?? "2026-12-30",
      },
      201,
    );
    return base.cmd(`/${draft.id}/start`, { expectedRevision: draft.revision });
  };
  return { ...base, createRunning };
}

describe("ExperimentSummarySchema evidence enrichment", () => {
  it("populates evidenceCount and lastEvidenceAt accurately across list and find", async () => {
    const fx = createFixture("2026-12-30T18:00:00.000Z");
    const running = await fx.createRunning("Compression trial");
    expect(running.evidenceCount).toBe(0);
    expect(running.lastEvidenceAt).toBeNull();

    fx.advanceMs(5000);
    const first = await fx.cmd(`/${running.id}/evidence`, {
      expectedRevision: running.revision,
      note: "First sample: -28% bytes",
    });
    expect(first.evidenceCount).toBe(1);
    expect(first.lastEvidenceAt).toBe("2026-12-30T18:00:05.000Z");

    fx.advanceMs(10_000);
    const second = await fx.cmd(`/${running.id}/evidence`, {
      expectedRevision: first.revision,
      note: "Second sample: -35% bytes",
    });
    expect(second.evidenceCount).toBe(2);
    expect(second.lastEvidenceAt).toBe("2026-12-30T18:00:15.000Z");

    const listRes = await fx.pub.request(
      `${EXPERIMENTS_API_PATH}?view=running`,
      {
        headers: ExperimentTestFixture.headers,
      },
    );
    const list = ExperimentListSchema.parse(await listRes.json());
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: running.id,
      evidenceCount: 2,
      lastEvidenceAt: "2026-12-30T18:00:15.000Z",
    });
  });

  it("computes legacy evidence stats accurately from timeline events", () => {
    const stats = evidenceStatsFromTimeline([
      {
        kind: "created",
        actor: "toolkit",
        at: "2026-12-01T00:00:00.000Z",
        revision: 1,
      },
      {
        kind: "evidence",
        actor: "toolkit",
        at: "2026-12-02T01:00:00.000Z",
        revision: 2,
        note: "Observation 1",
      },
      {
        kind: "evidence",
        actor: "toolkit",
        at: "2026-12-03T02:00:00.000Z",
        revision: 3,
        note: "Observation 2",
      },
    ]);
    expect(stats).toEqual({
      evidenceCount: 2,
      lastEvidenceAt: "2026-12-03T02:00:00.000Z",
    });
  });
});

describe("Owner handoff command", () => {
  it("atomically transfers ownership with revision check, idempotency, and timeline event over REST and tRPC", async () => {
    const fx = createFixture();
    const running = await fx.createRunning("Handoff target", {
      owner: "claude:session-old",
    });

    // Stale revision fails with 409.
    const stale = await fx.post(`/${running.id}/handoff`, {
      requestId: crypto.randomUUID(),
      expectedRevision: running.revision - 1,
      toOwner: "claude:session-new",
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "revision_conflict" });

    // Same-owner handoff fails with 422.
    const same = await fx.post(`/${running.id}/handoff`, {
      requestId: crypto.randomUUID(),
      expectedRevision: running.revision,
      toOwner: "claude:session-old",
    });
    expect(same.status).toBe(422);
    expect(await same.json()).toMatchObject({ code: "same_owner" });

    // Valid handoff via REST updates owner and records timeline event.
    const reqId = crypto.randomUUID();
    const first = await fx.post(`/${running.id}/handoff`, {
      requestId: reqId,
      expectedRevision: running.revision,
      toOwner: "claude:session-new",
      note: "Session ending, handing off monitoring",
    });
    expect(first.status).toBe(200);
    const handed = ExperimentSchema.parse(await first.json());
    expect(handed.owner).toBe("claude:session-new");
    expect(handed.revision).toBe(running.revision + 1);
    expect(handed.timeline.at(-1)).toMatchObject({
      kind: "handoff",
      fromOwner: "claude:session-old",
      toOwner: "claude:session-new",
      note: "Session ending, handing off monitoring",
      revision: handed.revision,
    });

    // Idempotent retry replays the original handoff response.
    const replay = await fx.post(`/${running.id}/handoff`, {
      requestId: reqId,
      expectedRevision: running.revision,
      toOwner: "claude:session-new",
      note: "Session ending, handing off monitoring",
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(handed);

    // Valid handoff via tRPC using EXP-N identifier without optional note.
    const { status, envelope } = await fx.trpc("handoff", {
      id: "EXP-1",
      input: {
        requestId: crypto.randomUUID(),
        expectedRevision: handed.revision,
        toOwner: "jerred",
      },
    });
    expect(status).toBe(200);
    const viaTrpc = ExperimentSchema.parse(envelope?.result?.data);
    expect(viaTrpc.owner).toBe("jerred");
    expect(viaTrpc.timeline.at(-1)).toMatchObject({
      kind: "handoff",
      fromOwner: "claude:session-new",
      toOwner: "jerred",
    });
    expect(viaTrpc.timeline.at(-1)).not.toHaveProperty("note");

    // Terminal experiments cannot be handed off.
    const decided = await fx.cmd(`/${running.id}/review`, {
      expectedRevision: viaTrpc.revision,
      outcome: "inconclusive",
      rationale: "No signal",
    });
    const terminal = await fx.post(`/${running.id}/handoff`, {
      requestId: crypto.randomUUID(),
      expectedRevision: decided.revision,
      toOwner: "claude:other",
    });
    expect(terminal.status).toBe(409);
    expect(await terminal.json()).toMatchObject({ code: "invalid_state" });
  });
});

describe("Evidence gate on keep and revert decisions", () => {
  it("blocks keep and revert with 400 when no evidence or waiver is present, and allows extend/inconclusive", async () => {
    const fx = createFixture("2026-12-30T18:00:00.000Z");
    const exp = await fx.createRunning("Gated experiment", {
      reviewDate: "2026-12-30",
    });

    for (const outcome of ["keep", "revert"] as const) {
      const rest = await fx.post(`/${exp.id}/review`, {
        requestId: crypto.randomUUID(),
        expectedRevision: exp.revision,
        outcome,
        rationale: "Deciding without measurements",
      });
      expect(rest.status).toBe(400);
      expect(await rest.json()).toMatchObject({ code: "evidence_required" });

      const trpcRes = await fx.trpc("review", {
        id: exp.id,
        input: {
          requestId: crypto.randomUUID(),
          expectedRevision: exp.revision,
          outcome,
          rationale: "Deciding without measurements",
        },
      });
      expect(trpcRes.envelope?.error?.data).toMatchObject({
        code: "BAD_REQUEST",
        httpStatus: 400,
      });
    }

    // Waivers are rejected on extend and inconclusive at schema validation.
    const badWaiverExtend = await fx.post(`/${exp.id}/review`, {
      requestId: crypto.randomUUID(),
      expectedRevision: exp.revision,
      outcome: "extend",
      rationale: "Need more time",
      reviewDate: "2027-01-05",
      waiveEvidenceReason: "Not applicable",
    });
    expect(badWaiverExtend.status).toBe(400);

    const badWaiverInconclusive = await fx.post(`/${exp.id}/review`, {
      requestId: crypto.randomUUID(),
      expectedRevision: exp.revision,
      outcome: "inconclusive",
      rationale: "Too noisy",
      waiveEvidenceReason: "Not applicable",
    });
    expect(badWaiverInconclusive.status).toBe(400);

    // extend and inconclusive succeed without evidence.
    const extended = await fx.cmd(`/${exp.id}/review`, {
      expectedRevision: exp.revision,
      outcome: "extend",
      rationale: "Need more traffic",
      reviewDate: "2027-01-05",
    });
    expect(extended.reviewDate).toBe("2027-01-05");

    const inconclusive = await fx.cmd(`/${exp.id}/review`, {
      expectedRevision: extended.revision,
      outcome: "inconclusive",
      rationale: "Traffic confounded by holiday",
    });
    expect(inconclusive.status).toBe("decided");
    expect(inconclusive.decision).toBe("inconclusive");
  });

  it("allows keep and revert when an explicit waiver or >= 1 evidence entry is recorded", async () => {
    const fx = createFixture();
    const waivedExp = await fx.createRunning("Waived revert");
    const waived = await fx.cmd(`/${waivedExp.id}/review`, {
      expectedRevision: waivedExp.revision,
      outcome: "revert",
      rationale: "Emergency rollback after alert",
      waiveEvidenceReason: "Rolled back before measurement window completed",
    });
    expect(waived.status).toBe("decided");
    expect(waived.decision).toBe("revert");
    expect(waived.timeline.at(-1)).toMatchObject({
      kind: "review",
      outcome: "revert",
      waiveEvidenceReason: "Rolled back before measurement window completed",
    });

    const evidencedExp = await fx.createRunning("Evidenced keep");
    const withEvidence = await fx.cmd(`/${evidencedExp.id}/evidence`, {
      expectedRevision: evidencedExp.revision,
      note: "p50 latency dropped 22%",
    });
    const kept = await fx.cmd(`/${evidencedExp.id}/review`, {
      expectedRevision: withEvidence.revision,
      outcome: "keep",
      rationale: "Met success criteria",
    });
    expect(kept.status).toBe("decided");
    expect(kept.decision).toBe("keep");
  });
});

describe("Enriched /internal/v1/review-summary", () => {
  it("reports runningCount, missingEvidenceCount, dueMissingEvidenceCount, bounded dueExperiments, and truncation", async () => {
    const fx = createFixture("2026-12-30T18:00:00.000Z");

    // 1 future running experiment with no evidence
    await fx.createRunning("Future running", {
      owner: "jerred",
      reviewDate: "2027-01-10",
    });

    // 22 due running experiments (1 with evidence, 21 without evidence) to test cap at 20
    const withEv = await fx.createRunning("Oldest overdue with evidence", {
      owner: "claude:worker-1",
      reviewDate: "2026-12-27",
    });
    await fx.cmd(`/${withEv.id}/evidence`, {
      expectedRevision: withEv.revision,
      note: "Collected baseline comparison",
    });

    for (let i = 0; i < 21; i += 1) {
      await fx.createRunning(`Due trial ${String(i + 1)}`, {
        owner: `claude:worker-${String((i % 3) + 2)}`,
        reviewDate: i < 5 ? "2026-12-29" : "2026-12-30",
      });
    }

    const res = await fx.priv.request(EXPERIMENTS_REVIEW_SUMMARY_PATH);
    expect(res.status).toBe(200);
    const summary = ExperimentReviewSummarySchema.parse(await res.json());
    expect(summary.runningCount).toBe(23);
    expect(summary.dueCount).toBe(22);
    expect(summary.missingEvidenceCount).toBe(22);
    expect(summary.dueMissingEvidenceCount).toBe(21);
    expect(summary.dueTruncated).toBe(true);
    expect(summary.dueExperiments).toHaveLength(
      ExperimentLifecycleSummary.dueLimit,
    );
    expect(summary.dueExperiments[0]).toMatchObject({
      id: withEv.id,
      identifier: "EXP-2",
      title: "Oldest overdue with evidence",
      owner: "claude:worker-1",
      reviewDate: "2026-12-27",
      evidenceCount: 1,
      overdueDays: 3,
    });
    expect(summary.dueExperiments[1]).toMatchObject({
      reviewDate: "2026-12-29",
      evidenceCount: 0,
      lastEvidenceAt: null,
      overdueDays: 1,
    });
  });
});
