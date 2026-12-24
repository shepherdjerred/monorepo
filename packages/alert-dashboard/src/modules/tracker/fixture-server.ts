import { Temporal } from "@js-temporal/polyfill";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { ServerModule } from "#server/platform/module";
import type {
  TrackerBootstrap,
  TrackerForumInboxItem,
  TrackerIssue,
} from "./contract.ts";
import { createTrackerBffRouter, type TrackerBackend } from "./server.ts";

const FIXTURE_BOOTSTRAP: TrackerBootstrap = {
  teams: [
    { id: "team-sj", key: "SJ", name: "Jerred" },
    { id: "team-ai", key: "AI", name: "Agent Improvements" },
  ],
  states: [
    { id: "st-triage", name: "Triage", type: "triage", color: "#d97706" },
    { id: "st-backlog", name: "Backlog", type: "backlog", color: "#64748b" },
    { id: "st-todo", name: "Todo", type: "unstarted", color: "#2563eb" },
    {
      id: "st-progress",
      name: "In Progress",
      type: "started",
      color: "#0284c7",
    },
    { id: "st-done", name: "Done", type: "completed", color: "#16a34a" },
    { id: "st-canceled", name: "Canceled", type: "canceled", color: "#94a3b8" },
  ],
  labels: [
    { id: "lbl-bug", name: "Bug", color: "#dc2626" },
    { id: "lbl-ops", name: "Ops", color: "#0284c7" },
    { id: "lbl-ux", name: "UX", color: "#7c3aed" },
  ],
  projects: [
    { id: "proj-hub", slug: "hub", name: "Unified Hub" },
    {
      id: "proj-dx",
      slug: "developer-experience",
      name: "Developer Experience",
    },
  ],
  actors: [
    { key: "human:jerred", name: "Jerred", kind: "human" },
    { key: "agent:hub-ic", name: "Hub IC", kind: "agent" },
  ],
};

function initialFixtureIssues(): TrackerIssue[] {
  return [
    {
      id: "iss-sj-41",
      identifier: "SJ-41",
      title: "Review Tailscale egress rules for new Errors ingest endpoint",
      description: "Verify NetworkPolicy allows Errors read token from Hub.",
      revision: 3,
      priority: 2,
      urgency: "high",
      impact: "medium",
      effort: "s",
      team: { key: "SJ", name: "Jerred" },
      state: { id: "st-triage", name: "Triage", type: "triage" },
      assignee: { key: "human:jerred", name: "Jerred", kind: "human" },
      labels: [{ name: "Ops", color: "#0284c7" }],
      updatedAt: "2026-12-16T06:10:00.000Z",
    },
    {
      id: "iss-ai-912",
      identifier: "AI-912",
      title: "Scout worker memory spikes during patch-day backfill",
      description: "Triggered from alert PodMemoryHigh in scout-prod.",
      revision: 2,
      priority: 1,
      urgency: "high",
      impact: "high",
      effort: "m",
      team: { key: "AI", name: "Agent Improvements" },
      state: { id: "st-triage", name: "Triage", type: "triage" },
      assignee: null,
      labels: [{ name: "Bug", color: "#dc2626" }],
      updatedAt: "2026-12-16T06:25:00.000Z",
    },
    {
      id: "iss-ai-918",
      identifier: "AI-918",
      title: "Normalize Grafana Explore time range handoff from Hub",
      description: "Preserve brush-zoomed range on Metrics, Logs, and Traces.",
      revision: 1,
      priority: 3,
      urgency: "medium",
      impact: "medium",
      effort: "s",
      team: { key: "AI", name: "Agent Improvements" },
      state: { id: "st-triage", name: "Triage", type: "triage" },
      assignee: { key: "agent:hub-ic", name: "Hub IC", kind: "agent" },
      labels: [{ name: "UX", color: "#7c3aed" }],
      updatedAt: "2026-12-16T06:40:00.000Z",
    },
  ];
}

function createFixtureIssue(
  issues: TrackerIssue[],
  nextNumber: number,
  input: unknown,
): TrackerIssue {
  const parsed = z
    .object({
      teamKey: z.string(),
      title: z.string(),
      description: z.string().default(""),
      priority: z.number().optional(),
      urgency: z.enum(["high", "medium", "low"]).nullable().optional(),
      impact: z.enum(["high", "medium", "low"]).nullable().optional(),
      effort: z.enum(["xs", "s", "m", "l", "xl"]).nullable().optional(),
      stateName: z.string().optional(),
      assigneeKey: z.string().nullable().optional(),
      labels: z.array(z.string()).default([]),
    })
    .parse(input);
  const identifier = `${parsed.teamKey}-${String(nextNumber)}`;
  const state =
    FIXTURE_BOOTSTRAP.states.find(
      (s) => s.name === (parsed.stateName ?? "Triage"),
    ) ?? FIXTURE_BOOTSTRAP.states[0];
  const assignee =
    parsed.assigneeKey === undefined || parsed.assigneeKey === null
      ? null
      : (FIXTURE_BOOTSTRAP.actors.find((a) => a.key === parsed.assigneeKey) ??
        null);
  const created: TrackerIssue = {
    id: `iss-${identifier.toLowerCase()}`,
    identifier,
    title: parsed.title,
    description: parsed.description,
    revision: 1,
    priority: parsed.priority ?? 2,
    urgency: parsed.urgency ?? null,
    impact: parsed.impact ?? null,
    effort: parsed.effort ?? null,
    team: { key: parsed.teamKey },
    ...(state === undefined ? {} : { state }),
    assignee,
    labels: parsed.labels.map((name) => ({ name })),
    updatedAt: Temporal.Now.instant().toString(),
  };
  issues.unshift(created);
  return created;
}

function updateFixtureIssue(
  issues: TrackerIssue[],
  input: unknown,
): TrackerIssue {
  const parsed = z
    .object({
      identifier: z.string(),
      expectedRevision: z.number().int().positive(),
      stateName: z.string().optional(),
      priority: z.number().optional(),
      assigneeKey: z.string().nullable().optional(),
    })
    .parse(input);
  const index = issues.findIndex(
    (item) => item.identifier === parsed.identifier,
  );
  const current = issues[index];
  if (current === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Issue not found" });
  }
  if (current.revision !== parsed.expectedRevision) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `${current.identifier} was modified concurrently (expected revision ${String(parsed.expectedRevision)}, current ${String(current.revision)}).`,
    });
  }
  const nextState =
    parsed.stateName === undefined
      ? current.state
      : (FIXTURE_BOOTSTRAP.states.find((s) => s.name === parsed.stateName) ??
        current.state);
  const nextAssignee =
    parsed.assigneeKey === undefined
      ? current.assignee
      : parsed.assigneeKey === null
        ? null
        : (FIXTURE_BOOTSTRAP.actors.find((a) => a.key === parsed.assigneeKey) ??
          null);
  const updated: TrackerIssue = {
    ...current,
    revision: current.revision + 1,
    ...(nextState === undefined ? {} : { state: nextState }),
    ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
    assignee: nextAssignee,
    updatedAt: Temporal.Now.instant().toString(),
  };
  issues[index] = updated;
  return updated;
}

function filterFixtureIssues(
  issues: readonly TrackerIssue[],
  input: unknown,
): { items: TrackerIssue[]; nextCursor: null; total: number } {
  const filter = z
    .object({
      teamKey: z.string().optional(),
      states: z.array(z.string()).optional(),
      search: z.string().optional(),
      limit: z.number().optional(),
    })
    .parse(input ?? {});
  const needle = filter.search?.toLowerCase();
  const filtered = issues.filter((issue) => {
    if (filter.teamKey !== undefined && issue.team?.key !== filter.teamKey) {
      return false;
    }
    if (
      filter.states !== undefined &&
      filter.states.length > 0 &&
      !filter.states.includes(issue.state?.name ?? "")
    ) {
      return false;
    }
    if (
      needle !== undefined &&
      needle !== "" &&
      !issue.identifier.toLowerCase().includes(needle) &&
      !issue.title.toLowerCase().includes(needle)
    ) {
      return false;
    }
    return true;
  });
  return {
    items: filtered.slice(0, filter.limit ?? 30),
    nextCursor: null,
    total: filtered.length,
  };
}

/**
 * Stateful in-memory Tracker BFF for `bun run dev:fixture`, e2e, and visual
 * verification without a live Tracker database.
 */
export function createFixtureTrackerServerModule(): ServerModule {
  let nextNumber = 920;
  const issues = initialFixtureIssues();
  const inbox: TrackerForumInboxItem[] = [
    {
      id: "fm-905",
      identifier: "FM-905",
      kind: "discussion",
      title: "Hub & First-Party Platform Phase 2 coordination",
      status: "open",
      revision: 2,
      unread: true,
      updatedAt: "2026-12-16T06:45:00.000Z",
    },
  ];

  const backend: TrackerBackend = {
    query: (procedure, input) => {
      if (procedure === "meta.bootstrap") {
        return Promise.resolve(FIXTURE_BOOTSTRAP);
      }
      if (procedure === "issues.list") {
        return Promise.resolve(filterFixtureIssues(issues, input));
      }
      if (procedure === "issues.byIdentifier") {
        const { identifier } = z
          .object({ identifier: z.string() })
          .parse(input);
        const found = issues.find((item) => item.identifier === identifier);
        if (found === undefined) {
          return Promise.reject(
            new TRPCError({ code: "NOT_FOUND", message: "Issue not found" }),
          );
        }
        return Promise.resolve(found);
      }
      if (procedure === "forum.inbox") {
        return Promise.resolve(inbox.filter((item) => item.unread === true));
      }
      return Promise.reject(
        new TRPCError({
          code: "NOT_FOUND",
          message: `Unknown query ${procedure}`,
        }),
      );
    },
    mutate: (procedure, input) => {
      if (procedure === "issues.create") {
        nextNumber += 1;
        return Promise.resolve(createFixtureIssue(issues, nextNumber, input));
      }
      if (procedure === "issues.update") {
        return Promise.resolve(updateFixtureIssue(issues, input));
      }
      if (procedure === "forum.markRead") {
        const { id } = z.object({ id: z.string() }).parse(input);
        for (const item of inbox) {
          if (item.id === id || item.identifier === id) {
            Object.assign(item, { unread: false });
          }
        }
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ ok: true });
    },
    ready: () => Promise.resolve(true),
  };

  const router = createTrackerBffRouter(backend, () =>
    Promise.resolve({ login: "jerred", displayName: "Jerred" }),
  );
  return {
    id: "tracker",
    register() {
      // Exposed at `/api/tracker/trpc`.
    },
    trpc: {
      router,
      createContext: (request) => ({ request }),
    },
    ready: () => Promise.resolve(true),
  };
}
