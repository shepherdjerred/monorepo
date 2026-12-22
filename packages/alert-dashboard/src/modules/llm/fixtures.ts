import { Temporal } from "@js-temporal/polyfill";
import type { ArchiveConfig } from "@shepherdjerred/llm-observability";
import { Hono } from "hono";

import type { ServerModule } from "#server/platform/module";
import { systemClock } from "#shared/time";

import {
  buildFixturePolicies,
  buildFixtureQuotasAndPriorities,
  sha256Placeholder,
} from "./fixtures-data.ts";
import { buildFixtureDailySpend } from "./fixtures-daily-spend.ts";
import { buildArchiveObject, buildTempoTraces } from "./fixtures-tempo.ts";
import { buildFixtureTracesAndSpend } from "./fixtures-traces.ts";
import {
  BillingModeSchema,
  CreateVirtualKeyInputSchema,
  DailySpendQuerySchema,
  RecordedProviderSchema,
  SetPriorityRequestSchema,
  ToggleKeyRequestSchema,
  UpsertAliasRequestSchema,
  UpsertBudgetRequestSchema,
  UpsertKillSwitchRequestSchema,
  type BudgetPolicy,
  type KillSwitch,
  type ModelAlias,
  type ProviderPriority,
  type QuotaSnapshot,
  type SpendSummaryRow,
  type TraceArchiveRow,
  type VirtualKeyRecord,
} from "./schema.ts";
import { createLlmGatewayServerModule } from "./server.ts";
import type { LlmTempoPort } from "./server-payload.ts";

const FIXTURE_ARCHIVE_CONFIG: ArchiveConfig = {
  bucket: "llm-archive",
  prefix: "llm-archive/v1",
  region: "us-east-1",
  endpoint: "http://seaweedfs-s3.seaweedfs.svc:8333",
  accessKeyId: "fixture-access-key",
  secretAccessKey: "fixture-secret-key",
  forcePathStyle: true,
};

type FixtureState = {
  readonly keys: VirtualKeyRecord[];
  readonly budgets: BudgetPolicy[];
  readonly aliases: ModelAlias[];
  readonly killSwitches: KillSwitch[];
  readonly quotas: QuotaSnapshot[];
  readonly priorities: ProviderPriority[];
  readonly traces: TraceArchiveRow[];
  readonly spendRows: SpendSummaryRow[];
};

function buildInitialState(): FixtureState {
  const now = systemClock.now();
  const iso = (minutesAgo: number): string =>
    now.subtract({ minutes: minutesAgo }).toString();
  const isoFuture = (minutesAhead: number): string =>
    now.add({ minutes: minutesAhead }).toString();

  return {
    ...buildFixturePolicies(iso),
    ...buildFixtureQuotasAndPriorities(iso, isoFuture),
    ...buildFixtureTracesAndSpend(iso),
  };
}

function buildFixtureUpstreamApp(state: FixtureState): Hono {
  const app = new Hono();
  app.get("/healthz", (c) => c.json({ status: "ok" }));
  app.get("/readyz", (c) => c.json({ status: "ok" }));
  app.get("/admin/v1/keys", (c) => c.json(state.keys));
  app.post("/admin/v1/keys", async (c) => {
    const parsed = CreateVirtualKeyInputSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "Bad request" }, 400);
    const slug = parsed.data.name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]/gu, "")
      .slice(0, 8);
    const prefix = `gw-${slug || "key"}-${String(state.keys.length + 1).padStart(2, "0")}`;
    const created: VirtualKeyRecord = {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      key_prefix: prefix,
      key_hash: sha256Placeholder(prefix.slice(-1)),
      workload: parsed.data.workload,
      owner: parsed.data.owner,
      allowed_providers: parsed.data.allowed_providers,
      allowed_models: parsed.data.allowed_models,
      rpm_limit: parsed.data.rpm_limit ?? null,
      tpm_limit: parsed.data.tpm_limit ?? null,
      enabled: true,
      created_at: systemClock.now().toString(),
      revoked_at: null,
    };
    state.keys.push(created);
    return c.json(
      {
        key: created,
        plaintext_key: `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`,
      },
      201,
    );
  });
  app.post("/admin/v1/keys/:id/toggle", async (c) => {
    const id = c.req.param("id");
    const existing = state.keys.find((entry) => entry.id === id);
    if (existing === undefined)
      return c.json({ error: `virtual key ${id} not found` }, 404);
    const raw = await c.req.text();
    const parsed =
      raw.trim() === ""
        ? { enabled: undefined }
        : ToggleKeyRequestSchema.parse(JSON.parse(raw));
    existing.enabled = parsed.enabled ?? !existing.enabled;
    return c.json({ id: existing.id, enabled: existing.enabled });
  });
  app.get("/admin/v1/budgets", (c) => {
    const keyId = c.req.query("key_id");
    return c.json(
      keyId === undefined
        ? state.budgets
        : state.budgets.filter((entry) => entry.virtual_key_id === keyId),
    );
  });
  app.post("/admin/v1/budgets", async (c) => {
    const req = UpsertBudgetRequestSchema.parse(await c.req.json());
    const ts = systemClock.now().toString();
    const idx = state.budgets.findIndex(
      (e) => e.virtual_key_id === req.virtual_key_id && e.period === req.period,
    );
    const existing = idx === -1 ? undefined : state.budgets[idx];
    const saved: BudgetPolicy = {
      id: existing?.id ?? crypto.randomUUID(),
      virtual_key_id: req.virtual_key_id,
      period: req.period,
      soft_limit_usd: req.soft_limit_usd ?? null,
      hard_limit_usd: req.hard_limit_usd,
      created_at: existing?.created_at ?? ts,
      updated_at: ts,
    };
    if (idx === -1) state.budgets.push(saved);
    else state.budgets[idx] = saved;
    return c.json(saved);
  });
  app.get("/admin/v1/aliases", (c) => c.json(state.aliases));
  app.post("/admin/v1/aliases", async (c) => {
    const req = UpsertAliasRequestSchema.parse(await c.req.json());
    const saved: ModelAlias = {
      alias: req.alias,
      target_provider: req.target_provider,
      target_model: req.target_model,
      fallback_provider: req.fallback_provider ?? null,
      fallback_model: req.fallback_model ?? null,
      enabled: req.enabled ?? true,
      updated_at: systemClock.now().toString(),
    };
    const idx = state.aliases.findIndex((e) => e.alias === saved.alias);
    if (idx === -1) state.aliases.push(saved);
    else state.aliases[idx] = saved;
    return c.json(saved);
  });
  app.delete("/admin/v1/aliases/:alias", (c) => {
    const slug = c.req.param("alias");
    const idx = state.aliases.findIndex((e) => e.alias === slug);
    if (idx === -1) return c.json({ error: `alias ${slug} not found` }, 404);
    state.aliases.splice(idx, 1);
    return c.json({ deleted: slug });
  });
  app.get("/admin/v1/kill-switches", (c) => c.json(state.killSwitches));
  app.post("/admin/v1/kill-switches", async (c) => {
    const req = UpsertKillSwitchRequestSchema.parse(await c.req.json());
    const idx = state.killSwitches.findIndex(
      (e) => e.scope === req.scope && e.target === req.target,
    );
    const existing = idx === -1 ? undefined : state.killSwitches[idx];
    const saved: KillSwitch = {
      id: existing?.id ?? crypto.randomUUID(),
      scope: req.scope,
      target: req.target,
      reason: req.reason ?? "",
      active: req.active,
      updated_at: systemClock.now().toString(),
    };
    if (idx === -1) state.killSwitches.push(saved);
    else state.killSwitches[idx] = saved;
    return c.json(saved);
  });
  app.get("/admin/v1/quotas", (c) => c.json(state.quotas));
  app.get("/admin/v1/priorities", (c) =>
    c.json([...state.priorities].sort((a, b) => a.priority - b.priority)),
  );
  app.post("/admin/v1/priorities", async (c) => {
    const req = SetPriorityRequestSchema.parse(await c.req.json());
    const idx = state.priorities.findIndex((e) => e.provider === req.provider);
    const saved: ProviderPriority = {
      provider: req.provider,
      priority: req.priority,
      updated_at: systemClock.now().toString(),
    };
    if (idx === -1) state.priorities.push(saved);
    else state.priorities[idx] = saved;
    return c.json({ provider: req.provider, priority: req.priority });
  });
  app.get("/admin/v1/traces", (c) => {
    const providerParam = c.req.query("provider");
    const billingParam = c.req.query("billing_mode");
    const callerParam = c.req.query("caller");
    const sessionParam = c.req.query("session_id");
    const limitParam = c.req.query("limit");
    const provider =
      providerParam === undefined
        ? null
        : RecordedProviderSchema.parse(providerParam);
    const billingMode =
      billingParam === undefined ? null : BillingModeSchema.parse(billingParam);
    const limit =
      limitParam === undefined
        ? state.traces.length
        : Math.max(1, Number(limitParam));
    return c.json(
      state.traces
        .filter(
          (row) =>
            (provider === null || row.provider === provider) &&
            (billingMode === null || row.billing_mode === billingMode) &&
            (callerParam === undefined || row.caller === callerParam) &&
            (sessionParam === undefined || row.session_id === sessionParam),
        )
        .slice(0, limit),
    );
  });
  app.get("/admin/v1/spend", (c) => c.json(state.spendRows));
  app.get("/admin/v1/spend/daily", (c) => {
    const query = DailySpendQuerySchema.parse(c.req.query());
    const until =
      query.until === undefined
        ? systemClock.now()
        : Temporal.Instant.from(query.until);
    const since =
      query.since === undefined
        ? until.subtract({ hours: 30 * 24 })
        : Temporal.Instant.from(query.since);
    return c.json(buildFixtureDailySpend(state.traces, since, until));
  });
  return app;
}

export function createFixtureLlmServerModule(): ServerModule {
  const state = buildInitialState();
  const tempoTraces = buildTempoTraces();
  const archiveObjects = new Map<string, Record<string, unknown>>(
    state.traces.map((row) => [
      row.archive_key,
      buildArchiveObject(
        row,
        state.keys.find((key) => key.name === row.caller)?.workload ??
          "default",
      ),
    ]),
  );
  const upstreamApp = buildFixtureUpstreamApp(state);
  const tempo: LlmTempoPort = {
    getTrace: (traceId) =>
      Promise.resolve(tempoTraces.get(traceId.toLowerCase()) ?? null),
  };

  return createLlmGatewayServerModule({
    origin: "http://llm-gateway.fixture",
    token: "local-fixture-only",
    authorize: () => Promise.resolve(null),
    archive: FIXTURE_ARCHIVE_CONFIG,
    archiveReader: (_config, key) => {
      const found = archiveObjects.get(key);
      return Promise.resolve(
        found === undefined ? undefined : JSON.stringify(found),
      );
    },
    tempo,
    fetch: Object.assign(
      (input: URL | RequestInfo, init?: RequestInit) =>
        Promise.resolve(
          upstreamApp.fetch(
            input instanceof Request ? input : new Request(input, init),
          ),
        ),
      { preconnect: globalThis.fetch.preconnect },
    ),
  });
}
