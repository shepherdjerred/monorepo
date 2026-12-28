import {
  MergeListSchema,
  MergeTimingSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import { woodpeckerPipelineLink } from "@shepherdjerred/ops-model/tool-links.ts";
import type { ServerModule } from "#server/platform/module";
import { activityFixture } from "./activity-fixture.ts";

const batch = {
  mode: "single",
  attempt: 1,
  revision: 3,
  terminal: false,
  needsAction: false,
  commits: [],
  queuePosition: null,
  reason: null,
  githubRequestId: null,
  prepared: null,
  createdAt: "2026-12-01T11:10:00Z",
  updatedAt: "2026-12-01T11:34:00Z",
};
const member = (pr: number) => ({
  pr,
  headSha: pr.toString(16).repeat(40).slice(0, 40),
});
const fixture = MergeListSchema.parse({
  items: [
    {
      ...batch,
      id: "MB-123",
      state: "needs-action",
      attempt: 2,
      mode: "atomic",
      members: [member(4815), member(4816), member(4817)],
      needsAction: true,
      affectedPr: 4817,
      reason:
        "The integration tests failed. Fix the check and retry the full stack.",
      pipelineUrl: woodpeckerPipelineLink(2854).url,
    },
    {
      ...batch,
      id: "MB-121",
      state: "reconciling",
      queuePosition: 1,
      mode: "atomic",
      members: [member(2081), member(2082), member(2083)],
      prepared: {
        baseSha: "b".repeat(40),
        treeSha: "c".repeat(40),
        stackNumber: 73,
      },
      githubRequestId: "fixture",
      pipelineUrl: woodpeckerPipelineLink(2852).url,
    },
    {
      ...batch,
      id: "MB-122",
      state: "queued",
      queuePosition: 2,
      members: [member(4812)],
      affectedPr: 4812,
      reason: "Waiting for code review.",
    },
    {
      ...batch,
      id: "MB-120",
      state: "merged",
      terminal: true,
      members: [member(4810)],
      commits: ["d".repeat(40)],
      mainPipeline: {
        status: "success",
        reason: "Published the landed revision.",
        id: 2851,
        url: woodpeckerPipelineLink(2851).url,
        urls: [woodpeckerPipelineLink(2851).url],
        duplicateCount: 0,
      },
    },
    {
      ...batch,
      id: "MB-119",
      state: "cancelled",
      terminal: true,
      reason: "Cancelled by operator",
      members: [member(4805)],
    },
  ],
});

export const mergeFixtureModule: ServerModule = {
  id: "merge",
  register(app) {
    const activity = activityFixture();
    const queue = MergeListSchema.parse({
      items: [
        ...fixture.items,
        ...activity.batches.items.filter(
          (item) => !fixture.items.some((existing) => existing.id === item.id),
        ),
      ],
    });
    app.get("/v1/activity", (context) => context.json(activity));
    app.get("/v1", (context) => context.json(queue));
    app.get("/v1/trains", (context) => context.json({ items: [] }));
    app.get("/v1/:id/timing", (context) => {
      const item = queue.items.find(
        (entry) => entry.id === context.req.param("id"),
      );
      if (!item) return context.notFound();
      const prior = {
        attempt: 1,
        state: "needs-action",
        startedAt: batch.createdAt,
        endedAt: "2026-12-01T11:18:00Z",
        reason: "A required check failed on the previous head.",
        queueMs: 60_000,
        verificationMs: 420_000,
        ciMs: 362_000,
        candidateCount: 0,
        landingMs: null,
        mainProofMs: null,
        deployMs: null,
        tipSha: null,
      };
      const current = {
        ...prior,
        attempt: item.attempt,
        state: item.state,
        reason: item.reason,
        startedAt: item.attempt === 2 ? "2026-12-01T11:20:00Z" : item.createdAt,
        endedAt: item.terminal || item.needsAction ? item.updatedAt : null,
        queueMs: 151_000,
        verificationMs: 689_000,
        ciMs: item.pipelineUrl === undefined ? null : 633_000,
        landingMs:
          item.prepared !== null || item.commits.length > 0 ? 44_000 : null,
        mainProofMs: item.mainPipeline === undefined ? null : 556_000,
        tipSha: item.commits.at(-1) ?? null,
      };
      return context.json(
        MergeTimingSchema.parse({
          id: item.id,
          attempts: item.attempt === 2 ? [prior, current] : [current],
        }),
      );
    });
  },
};
