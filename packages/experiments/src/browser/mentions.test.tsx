import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Experiment } from "@shepherdjerred/experiments/contract";
import { experimentDetailQuery } from "./api.ts";
import { experimentsApi, type ExperimentsClient } from "./client.ts";
import { ExperimentDetailPage } from "./detail-page.tsx";

type MentionsResult = Awaited<
  ReturnType<ExperimentsClient["experiments"]["mentions"]["query"]>
>;

const API = "/api/v1/experiments";
const EXPERIMENT: Experiment = {
  id: "00000000-0000-4000-8000-000000000001",
  identifier: "EXP-1",
  revision: 1,
  title: "Cache warmup experiment",
  owner: "jerred",
  status: "running",
  reviewDate: "2026-12-31",
  createdAt: "2026-11-28T12:00:00Z",
  updatedAt: "2026-11-28T12:00:00Z",
  startedAt: "2026-11-28T12:00:00Z",
  decidedAt: null,
  isDue: false,
  decision: null,
  evidenceCount: 0,
  lastEvidenceAt: null,
  plan: {
    change: "Pre-warm cache",
    hypothesis: "Improves p95 latency",
    scope: "API",
    successCriteria: "p95 < 50ms",
    measurementMethod: "Prometheus",
    baseline: "",
    guardrails: "",
  },
  originalPlan: null,
  originalReviewDate: null,
  timeline: [],
};

async function renderDetailWithMentions(
  mentions: MentionsResult,
): Promise<string> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const api = experimentsApi(queryClient, API);
  queryClient.setQueryData([...experimentDetailQuery(api, "EXP-1").queryKey], {
    kind: "data",
    value: EXPERIMENT,
  });
  queryClient.setQueryData(
    [
      "experiments",
      API,
      ...api.trpc.experiments.mentions.queryKey({ id: "EXP-1" }),
    ],
    mentions,
  );

  const rootRoute = createRootRoute({
    component: () => <ExperimentDetailPage api={API} id="EXP-1" />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/experiments/EXP-1"] }),
  });
  await router.load();

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("ExperimentDetailPage Mentioned in UI", () => {
  it("renders backlink items with EntityChip and RichText inline entity chips", async () => {
    const html = await renderDetailWithMentions({
      ref: "EXP-1",
      queriedRefs: ["AI-42"],
      items: [
        {
          identifier: "AI-99",
          kind: "tracker-issue",
          title: "Follow up on cache warmup",
          status: "In Progress",
          url: "https://tracker.tailnet-1a49.ts.net/issues/AI-99",
          reasons: ["mention"],
          snippet: "References AI-42 and INC-7 rollback notes",
          updatedAt: "2026-11-28T12:00:00.000Z",
        },
      ],
      sources: [{ source: "tracker-issues", status: "ok", items: [] }],
    });

    expect(html).toContain("Mentioned in");
    expect(html).toContain('data-entity-kind="tracker-issue"');
    expect(html).toContain("Issue AI-99");
    expect(html).toContain("Follow up on cache warmup");
    expect(html).toContain('data-entity-kind="incident"');
    expect(html).toContain("INC-7");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("renders warning Banner and never shows empty state when a source is unavailable", async () => {
    const html = await renderDetailWithMentions({
      ref: "EXP-1",
      queriedRefs: ["AI-42"],
      items: [],
      sources: [
        { source: "tracker-issues", status: "ok", items: [] },
        {
          source: "incidents",
          status: "unavailable",
          error: "Timed out after 2500ms",
          items: [],
        },
      ],
    });

    expect(html).toContain("Partial results");
    expect(html).toContain("incidents (Timed out after 2500ms)");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("renders empty state only when all sources succeed with zero items", async () => {
    const html = await renderDetailWithMentions({
      ref: "EXP-1",
      queriedRefs: ["AI-42"],
      items: [],
      sources: [{ source: "tracker-issues", status: "ok", items: [] }],
    });

    expect(html).toContain("Not mentioned elsewhere yet.");
    expect(html).not.toContain("Partial results");
  });
});
