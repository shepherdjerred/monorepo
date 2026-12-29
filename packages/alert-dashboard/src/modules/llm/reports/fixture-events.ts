import { sha256Placeholder } from "#modules/llm/fixtures-data.ts";
import { fixtureCostUsd } from "#modules/llm/reports/fixture-catalog.ts";
import type { SessionTurn } from "#modules/llm/reports/schema.ts";
import {
  RecordedProviderSchema,
  TraceCostBasisSchema,
  type BillingMode,
  type Provider,
  type TraceArchiveRow,
} from "#modules/llm/schema.ts";

/** One recorded gateway request, with the virtual key that made it. */
export type FixtureEvent = Omit<SessionTurn, "archive_key"> & {
  readonly trace_id: string;
  readonly host: string;
  readonly span_id: string;
  readonly virtual_key: string | null;
  readonly subject: readonly [string, string] | null;
  readonly turn_index: number;
};

type Profile = {
  readonly caller: string;
  readonly host: string;
  readonly billing: BillingMode;
  readonly provider: Provider;
  readonly models: readonly string[];
  readonly key: string | null;
  readonly sessionsPerDay: number;
  readonly turns: number;
  readonly context: number;
  readonly cachedShare: number;
};

const DAYS = 30;
const MINUTES_PER_DAY = 1440;

function profile(
  identity: readonly [
    caller: string,
    host: string,
    provider: Provider,
    key?: string,
  ],
  models: readonly string[],
  shape: readonly [
    sessionsPerDay: number,
    turns: number,
    context: number,
    cachedShare: number,
  ],
): Profile {
  const [caller, host, provider, key] = identity;
  const [sessionsPerDay, turns, context, cachedShare] = shape;
  return {
    caller,
    host,
    provider,
    billing: key === undefined ? "subscription" : "api",
    models,
    key: key ?? null,
    sessionsPerDay,
    turns,
    context,
    cachedShare,
  };
}

const PROFILES: readonly Profile[] = [
  profile(
    ["claude", "macbook", "anthropic"],
    ["claude-opus-4-5", "claude-sonnet-4-5"],
    [2, 9, 42_000, 0.82],
  ),
  profile(
    ["claude", "karpathy", "anthropic"],
    ["claude-sonnet-4-5"],
    [1, 7, 38_000, 0.79],
  ),
  profile(
    ["codex", "karpathy", "openai"],
    ["gpt-5.4-codex"],
    [2, 8, 31_000, 0.7],
  ),
  profile(
    ["agy", "macbook", "google"],
    ["gemini-2.5-pro"],
    [1, 6, 26_000, 0.4],
  ),
  profile(["grok", "desktop", "xai"], ["grok-3-mini"], [1, 5, 14_000, 0.2]),
  profile(
    ["muse", "jobs", "meta"],
    ["muse-spark-preview"],
    [1, 4, 12_000, 0.1],
  ),
  profile(
    ["scout-for-lol", "k8s-worker-01", "openai", "scout-for-lol"],
    ["gpt-5.4", "gpt-5.4-mini"],
    [3, 3, 9000, 0.35],
  ),
  profile(
    ["temporal", "k8s-worker-01", "anthropic", "temporal"],
    ["claude-sonnet-4-5", "claude-haiku-4-5"],
    [2, 4, 18_000, 0.5],
  ),
  profile(
    ["storm-brain", "k8s-worker-02", "xai", "storm-brain"],
    ["grok-3-mini"],
    [2, 4, 6000, 0.15],
  ),
  profile(
    ["streambot", "k8s-worker-02", "groq", "streambot"],
    ["llama-3.3-70b-versatile"],
    [1, 6, 1400, 0],
  ),
];

/** Mulberry32: the same fixture on every run, without a real random source. */
function seededRandom(seed: number): () => number {
  let state = Math.trunc(seed);
  return () => {
    state = Math.trunc(state + 0x6d_2b_79_f5);
    const step = Math.imul(state ^ (state >>> 15), state | 1);
    const mixed = (step + Math.imul(step ^ (step >>> 7), step | 61)) ^ step;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function hexId(sequence: number, length: number, prefix: string): string {
  return `${prefix}${sequence.toString(16).padStart(length - prefix.length, "0")}`;
}

type SessionStart = {
  readonly owner: Profile;
  readonly name: string;
  readonly minutesAgo: number;
};

function statusFor(roll: number): number {
  if (roll > 0.988) return 529;
  if (roll > 0.965) return 429;
  return 200;
}

type TurnUsage = {
  readonly input: number;
  readonly cached: number;
  readonly cacheWrite: number;
  readonly output: number;
};

const NO_USAGE: TurnUsage = { input: 0, cached: 0, cacheWrite: 0, output: 0 };

function turnUsage(
  owner: Profile,
  index: number,
  random: () => number,
): TurnUsage {
  const context = Math.round(
    owner.context * (0.6 + index * 0.16) * (0.85 + random() * 0.3),
  );
  const cached = Math.round(context * (index === 0 ? 0 : owner.cachedShare));
  const cacheWrite =
    owner.provider === "anthropic" ? Math.round((context - cached) * 0.6) : 0;
  return {
    input: context - cached - cacheWrite,
    cached,
    cacheWrite,
    output: Math.round(220 + random() * 1700),
  };
}

function turnCost(owner: Profile, modelId: string, usage: TurnUsage) {
  const gross = fixtureCostUsd(modelId, usage);
  if (gross === null) {
    return {
      cost_usd: 0,
      cost_basis: "unknown",
      cost_basis_model: null,
      gross_catalog_cost_usd: null,
      complimentary_discount_usd: 0,
    };
  }
  const free = modelId === "gpt-5.4-mini" ? gross : 0;
  return {
    cost_usd: gross - free,
    cost_basis: owner.billing === "api" ? "catalog" : "api_equivalent",
    cost_basis_model: modelId,
    gross_catalog_cost_usd: gross,
    complimentary_discount_usd: free,
  };
}

/** OpenAI and compatible APIs count cached tokens as part of the input. */
function turnTokens(provider: Provider, usage: TurnUsage) {
  const anthropic = provider === "anthropic";
  return {
    input_tokens: anthropic ? usage.input : usage.input + usage.cached,
    cached_input_tokens: anthropic ? 0 : usage.cached,
    cache_read_tokens: anthropic ? usage.cached : 0,
    cache_write_tokens: usage.cacheWrite,
    output_tokens: usage.output,
    reasoning_tokens: provider === "openai" ? Math.round(usage.output / 3) : 0,
  };
}

function harnessIdentity(session: SessionStart) {
  const { owner, name } = session;
  return owner.billing === "api"
    ? { launch_id: null, agent_key: null, hc_terminal: null }
    : {
        launch_id: `launch-${name.slice(-8)}`,
        agent_key: `${owner.caller}:${owner.host}`,
        hc_terminal: `term-${name.slice(-4)}`,
      };
}

function buildTurn(
  session: SessionStart,
  position: { readonly index: number; readonly sequence: number },
  random: () => number,
  iso: (minutesAgo: number) => string,
): FixtureEvent {
  const { owner } = session;
  const status = statusFor(random());
  const answered = status === 200;
  const usage = answered ? turnUsage(owner, position.index, random) : NO_USAGE;
  const modelId =
    owner.models[position.sequence % owner.models.length] ?? "unknown";
  return {
    id: String(position.sequence),
    trace_id: hexId(position.sequence, 32, "f1"),
    span_id: hexId(position.sequence, 16, "e"),
    session_id: session.name,
    ...harnessIdentity(session),
    caller: owner.caller,
    host: owner.host,
    billing_mode: owner.billing,
    provider: owner.provider,
    model: modelId,
    response_model: answered ? modelId : null,
    service_tier: owner.provider === "openai" ? "default" : null,
    status_code: status,
    duration_ms: answered
      ? Math.round(900 + usage.output * 7 + random() * 2600)
      : 180,
    ttft_ms: answered ? Math.round(260 + random() * 1100) : null,
    fallback_count: owner.billing === "api" && random() > 0.96 ? 1 : 0,
    ...turnTokens(owner.provider, usage),
    ...turnCost(owner, modelId, usage),
    created_at: iso(session.minutesAgo - position.index * 2),
    virtual_key: owner.key,
    subject: null,
    turn_index: position.index,
  };
}

function buildSessions(random: () => number): SessionStart[] {
  const sessions: SessionStart[] = [];
  for (let day = 0; day < DAYS; day += 1) {
    for (const [slot, owner] of PROFILES.entries()) {
      const busy = Math.max(
        1,
        Math.round(owner.sessionsPerDay * (0.6 + random())),
      );
      for (let number = 0; number < busy; number += 1) {
        const ordinal = String(day * 100 + slot * 10 + number).padStart(4, "0");
        sessions.push({
          owner,
          name: `sess-${owner.caller}-${owner.host}-${ordinal}`,
          minutesAgo: day * MINUTES_PER_DAY + 70 + Math.round(random() * 1300),
        });
      }
    }
  }
  return sessions;
}

function eventFromTrace(row: TraceArchiveRow, index: number): FixtureEvent {
  const unpriced = row.cost_usd === 0;
  const subscription = row.billing_mode === "subscription";
  return {
    id: `seed-${String(index)}`,
    trace_id: row.trace_id,
    span_id: row.span_id,
    session_id: row.session_id,
    launch_id: null,
    agent_key: null,
    hc_terminal: null,
    caller: row.caller,
    host: row.host,
    billing_mode: row.billing_mode,
    provider: row.provider,
    model: row.model,
    response_model: row.model,
    service_tier: null,
    status_code: row.status_code,
    duration_ms: 840,
    ttft_ms: 310,
    fallback_count: 0,
    input_tokens: row.input_tokens,
    cached_input_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: row.output_tokens,
    reasoning_tokens: 0,
    cost_usd: row.cost_usd,
    cost_basis: unpriced ? "unknown" : "catalog",
    cost_basis_model: unpriced ? null : row.model,
    gross_catalog_cost_usd: unpriced ? null : row.cost_usd,
    complimentary_discount_usd: 0,
    created_at: row.started_at,
    virtual_key: subscription ? null : row.caller,
    subject:
      row.subject_kind === null || row.subject_id === null
        ? null
        : [row.subject_kind, row.subject_id],
    turn_index: 0,
  };
}

/** Newest first, like the gateway's own indexes. */
export function buildFixtureEvents(
  seeds: readonly TraceArchiveRow[],
  iso: (minutesAgo: number) => string,
): FixtureEvent[] {
  const random = seededRandom(7490);
  let sequence = 0;
  const generated = buildSessions(random).flatMap((session) => {
    const turns = Math.max(
      1,
      Math.round(session.owner.turns * (0.5 + random())),
    );
    return Array.from({ length: turns }, (_, index) => {
      sequence += 1;
      return buildTurn(session, { index, sequence }, random, iso);
    });
  });
  return [
    ...seeds.map((row, index) => eventFromTrace(row, index)),
    ...generated,
  ].toSorted((a, b) => b.created_at.localeCompare(a.created_at));
}

/** The ledger's row of a request. Those before `linkedSince` name no span. */
export function turnFromEvent(
  event: FixtureEvent,
  linkedSince: string,
): SessionTurn {
  const linked = event.created_at >= linkedSince;
  return {
    ...event,
    span_id: linked ? event.span_id : null,
    archive_key: linked ? traceFromEvent(event).archive_key : null,
  };
}

export function traceFromEvent(event: FixtureEvent): TraceArchiveRow {
  return {
    trace_id: event.trace_id,
    span_id: event.span_id,
    parent_span_id: null,
    billing_mode: event.billing_mode,
    provider: RecordedProviderSchema.parse(event.provider),
    model: event.model,
    caller: event.caller,
    host: event.host,
    session_id: event.session_id,
    launch_id: event.launch_id,
    hc_terminal: event.hc_terminal,
    agent_key: event.agent_key,
    subject_kind: event.subject?.[0] ?? null,
    subject_id: event.subject?.[1] ?? null,
    archive_bucket: "llm-archive",
    archive_key: `llm-archive/v1/fixture/${event.trace_id}/${event.span_id}.json.gz`,
    sha256: sha256Placeholder(event.span_id.at(-1) ?? "1"),
    compressed_bytes: 940,
    uncompressed_bytes: 3120,
    input_tokens: event.input_tokens,
    output_tokens: event.output_tokens,
    cost_usd: event.cost_usd,
    cost_basis: TraceCostBasisSchema.nullable().parse(event.cost_basis),
    cost_basis_model: event.cost_basis_model,
    status_code: event.status_code,
    started_at: event.created_at,
  };
}
