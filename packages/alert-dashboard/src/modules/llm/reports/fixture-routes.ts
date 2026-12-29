import { Temporal } from "@js-temporal/polyfill";
import type { Context, Hono } from "hono";

import {
  CreateGrantRequestSchema,
  FinanceDaysQuerySchema,
  RotateKeyRequestSchema,
  SessionsQuerySchema,
  SpendReportQuerySchema,
  TurnsQuerySchema,
  UpdateKeyRequestSchema,
  UpdatePlanRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import {
  catalogReport,
  facetCounts,
  filterEvents,
  fleetReport,
  groupedDailySpend,
  groupedSpend,
  sessionRows,
  totalSpend,
} from "#modules/llm/reports/fixture-aggregates.ts";
import {
  traceFromEvent,
  turnFromEvent,
  type FixtureEvent,
} from "#modules/llm/reports/fixture-events.ts";
import {
  financeDaily,
  financeSummary,
} from "#modules/llm/reports/fixture-finance.ts";
import type {
  AuditEntry,
  FleetHost,
  Grant,
  Plan,
} from "#modules/llm/reports/schema.ts";
import {
  TracesQuerySchema,
  UpsertSharedBudgetRequestSchema,
  type BudgetPolicy,
  type KillSwitch,
  type SharedBudget,
  type VirtualKeyRecord,
} from "#modules/llm/schema.ts";
import { queryInput } from "#modules/llm/server-forward.ts";
import { NEXT_CURSOR_HEADER } from "#modules/llm/server-payload.ts";
import { systemClock } from "#shared/time";

export type ReportFixtureState = {
  readonly events: readonly FixtureEvent[];
  readonly keys: VirtualKeyRecord[];
  readonly budgets: BudgetPolicy[];
  readonly killSwitches: KillSwitch[];
  readonly sharedBudgets: SharedBudget[];
  readonly plans: Plan[];
  readonly grants: Grant[];
  readonly auditLog: AuditEntry[];
  readonly heartbeats: ReadonlyMap<string, NonNullable<FleetHost["heartbeat"]>>;
};

function notFound(c: Context, message: string): Response {
  return c.json({ error: { code: "not_found", message } }, 404);
}

/** The real gateway still answers this for older callers; Hub never asks. */
function ungrouped(c: Context): Response {
  const message = "the fixture gateway only answers grouped spend";
  return c.json({ error: { code: "bad_request", message } }, 400);
}

/** The fixture's cursor is the number of rows already sent. */
function pageOf<T>(
  c: Context,
  rows: readonly T[],
  query: {
    readonly limit?: number | undefined;
    readonly cursor?: string | undefined;
  },
): readonly T[] {
  const start = Number(query.cursor ?? "0");
  const end = start + (query.limit ?? 100);
  if (end < rows.length) c.header(NEXT_CURSOR_HEADER, String(end));
  return rows.slice(start, end);
}

/** Older turns are from before the ledger kept spans. */
const LINKED_HOURS = 7 * 24;

/** Reports cover the last day unless asked; daily ones cover thirty. */
function since(hours: number): string {
  return systemClock.now().subtract({ hours }).toString();
}

function registerSpendRoutes(app: Hono, state: ReportFixtureState): void {
  app.get("/admin/v1/spend", (c) => {
    const query = SpendReportQuerySchema.parse(queryInput(c));
    if (query.group_by === undefined) return ungrouped(c);
    const events = filterEvents(state.events, { since: since(24), ...query });
    return c.json(
      query.group_by === "total"
        ? [totalSpend(events)]
        : groupedSpend(events, query.group_by),
    );
  });
  app.get("/admin/v1/spend/daily", (c) => {
    const query = SpendReportQuerySchema.parse(queryInput(c));
    if (query.group_by === undefined) return ungrouped(c);
    const events = filterEvents(state.events, {
      since: since(30 * 24),
      ...query,
    });
    if (query.group_by !== "total") {
      return c.json(groupedDailySpend(events, query.group_by));
    }
    const days = Map.groupBy(events, (event) => event.created_at.slice(0, 10));
    return c.json(
      [...days]
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([day, own]) => ({ day, ...totalSpend(own) })),
    );
  });
}

function registerTraceRoutes(app: Hono, state: ReportFixtureState): void {
  app.get("/admin/v1/traces", (c) => {
    const query = TracesQuerySchema.parse(queryInput(c));
    const matching = filterEvents(state.events, query);
    return c.json(
      pageOf(c, matching, query).map((event) => traceFromEvent(event)),
    );
  });
  app.get("/admin/v1/traces/:id", (c) => {
    const spans = state.events.filter(
      (event) => event.trace_id === c.req.param("id").toLowerCase(),
    );
    return spans.length === 0
      ? notFound(c, "trace is not archived")
      : c.json(spans.map((event) => traceFromEvent(event)));
  });
  app.get("/admin/v1/facets", (c) => {
    const query = TracesQuerySchema.parse(queryInput(c));
    return c.json(facetCounts(state.events, { since: since(24), ...query }));
  });
  app.get("/admin/v1/sessions", (c) => {
    const query = SessionsQuerySchema.parse(queryInput(c));
    const events = filterEvents(state.events, { since: since(24), ...query });
    return c.json(pageOf(c, sessionRows(events), query));
  });
  app.get("/admin/v1/sessions/:key/turns", (c) => {
    const { limit = 500, offset = 0 } = TurnsQuerySchema.parse(queryInput(c));
    const key = c.req.param("key");
    const turns = state.events
      .filter((event) => (event.session_id ?? event.trace_id) === key)
      .toReversed();
    return turns.length === 0
      ? notFound(c, `session '${key}' has no turns`)
      : c.json(
          turns
            .slice(offset, offset + limit)
            .map((turn) => turnFromEvent(turn, since(LINKED_HOURS))),
        );
  });
}

/** Whole UTC days, month to date unless asked. */
function daysOf(c: Context): {
  readonly since: string;
  readonly until: string;
} {
  const query = FinanceDaysQuerySchema.parse(queryInput(c));
  const today = systemClock.now().toZonedDateTimeISO("UTC").toPlainDate();
  const until = query.until ?? today.toString();
  const monthStart = Temporal.PlainDate.from(until).with({ day: 1 });
  return { since: query.since ?? monthStart.toString(), until };
}

function registerFinanceRoutes(app: Hono, state: ReportFixtureState): void {
  app.get("/admin/v1/finance/summary", (c) =>
    c.json(financeSummary(state.events, state, daysOf(c))),
  );
  app.get("/admin/v1/finance/daily", (c) =>
    c.json(financeDaily(state.events, state, daysOf(c))),
  );
  app.get("/admin/v1/finance/plans", (c) => c.json(state.plans));
  app.patch("/admin/v1/finance/plans/:provider", async (c) => {
    const patch = UpdatePlanRequestSchema.parse(await c.req.json());
    const plan = state.plans.find(
      (entry) => entry.provider === c.req.param("provider"),
    );
    if (plan === undefined) return notFound(c, "provider has no plan");
    return c.json(
      Object.assign(plan, patch, { updated_at: systemClock.now().toString() }),
    );
  });
  app.get("/admin/v1/finance/grants", (c) => c.json(state.grants));
  app.post("/admin/v1/finance/grants", async (c) => {
    const request = CreateGrantRequestSchema.parse(await c.req.json());
    const grant: Grant = {
      id: crypto.randomUUID(),
      provider: request.provider,
      grant_type: request.grant_type,
      amount_usd: request.amount_usd,
      granted_at: request.granted_at ?? systemClock.now().toString(),
      expires_at: request.expires_at ?? null,
      note: request.note ?? "",
    };
    state.grants.push(grant);
    return c.json(grant);
  });
}

function registerPolicyRoutes(app: Hono, state: ReportFixtureState): void {
  const byId = (c: Context) =>
    state.keys.find((key) => key.id === c.req.param("id"));
  app.patch("/admin/v1/keys/:id", async (c) => {
    const key = byId(c);
    if (key === undefined) return notFound(c, "virtual key not found");
    const patch = UpdateKeyRequestSchema.parse(await c.req.json());
    return c.json(Object.assign(key, patch));
  });
  app.post("/admin/v1/keys/:id/rotate", async (c) => {
    const key = byId(c);
    if (key === undefined) return notFound(c, "virtual key not found");
    const { grace_seconds: grace = 0 } = RotateKeyRequestSchema.parse(
      await c.req.json(),
    );
    const now = systemClock.now();
    Object.assign(key, {
      rotated_at: now.toString(),
      previous_key_expires_at:
        grace === 0 ? null : now.add({ seconds: grace }).toString(),
    });
    return c.json({
      key,
      plaintext_key: `${key.key_prefix}_fixture-only-not-a-secret`,
    });
  });
  app.get("/admin/v1/shared-budgets", (c) => c.json(state.sharedBudgets));
  app.post("/admin/v1/shared-budgets", async (c) => {
    const request = UpsertSharedBudgetRequestSchema.parse(await c.req.json());
    const now = systemClock.now().toString();
    const provider = request.provider ?? null;
    const index = state.sharedBudgets.findIndex(
      (budget) =>
        budget.provider === provider && budget.period === request.period,
    );
    const saved: SharedBudget = {
      id: state.sharedBudgets[index]?.id ?? crypto.randomUUID(),
      provider,
      period: request.period,
      soft_limit_usd: request.soft_limit_usd ?? null,
      hard_limit_usd: request.hard_limit_usd,
      spent_usd: state.sharedBudgets[index]?.spent_usd ?? 0,
      created_at: state.sharedBudgets[index]?.created_at ?? now,
      updated_at: now,
    };
    if (index === -1) state.sharedBudgets.push(saved);
    else state.sharedBudgets[index] = saved;
    return c.json(saved);
  });
  app.get("/admin/v1/audit-log", (c) => {
    const type = c.req.query("resource_type");
    const id = c.req.query("resource_id");
    const start =
      state.auditLog.findIndex((entry) => entry.id === c.req.query("before")) +
      1;
    return c.json(
      state.auditLog
        .slice(start)
        .filter(
          (entry) =>
            (type === undefined || entry.resource_type === type) &&
            (id === undefined || entry.resource_id === id),
        )
        .slice(0, Number(c.req.query("limit") ?? "100")),
    );
  });
  const collections: readonly (readonly [string, { readonly id: string }[]])[] =
    [
      ["keys", state.keys],
      ["budgets", state.budgets],
      ["shared-budgets", state.sharedBudgets],
      ["kill-switches", state.killSwitches],
      ["finance/grants", state.grants],
    ];
  for (const [path, rows] of collections) {
    app.delete(`/admin/v1/${path}/:id`, (c) => {
      const id = c.req.param("id");
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return notFound(c, `${id} not found`);
      rows.splice(index, 1);
      return c.json({ deleted: id });
    });
  }
}

/** The fixture gateway's reports, all read from one list of events. */
export function registerReportFixtures(
  app: Hono,
  state: ReportFixtureState,
): void {
  registerSpendRoutes(app, state);
  registerTraceRoutes(app, state);
  registerFinanceRoutes(app, state);
  registerPolicyRoutes(app, state);
  app.get("/admin/v1/catalog", (c) =>
    c.json(
      catalogReport(filterEvents(state.events, { since: since(30 * 24) })),
    ),
  );
  app.get("/admin/v1/fleet/parity", (c) =>
    c.json(fleetReport(state.events, state.heartbeats)),
  );
}
