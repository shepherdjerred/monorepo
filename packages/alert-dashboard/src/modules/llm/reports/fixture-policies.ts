import type { FixtureEvent } from "#modules/llm/reports/fixture-events.ts";
import type { AuditEntry, FleetHost } from "#modules/llm/reports/schema.ts";
import type {
  BudgetPolicy,
  KillSwitch,
  ModelAlias,
  SharedBudget,
  VirtualKeyRecord,
} from "#modules/llm/schema.ts";

type Policies = {
  readonly keys: VirtualKeyRecord[];
  readonly budgets: BudgetPolicy[];
  readonly aliases: ModelAlias[];
  readonly killSwitches: KillSwitch[];
};

const PERIOD_DAYS = { daily: 1, weekly: 7, monthly: 30 } as const;

function spentSince(
  events: readonly FixtureEvent[],
  since: string,
  key?: string,
): number {
  let total = 0;
  for (const event of events) {
    if (
      event.billing_mode === "api" &&
      event.created_at >= since &&
      (key === undefined || event.virtual_key === key)
    ) {
      total += event.cost_usd;
    }
  }
  return total;
}

function standing(
  spent: number,
  limits: { readonly soft: number | null; readonly hard: number },
  resetsAt: string,
) {
  return {
    spent_usd: spent,
    reserved_usd: 0,
    remaining_usd: Math.max(0, limits.hard - spent),
    utilization_ratio: spent / limits.hard,
    resets_at: resetsAt,
    soft_exceeded: limits.soft !== null && spent >= limits.soft,
  };
}

const BUDGET_ROW = {
  virtual_key_id: "11111111-1111-4111-8111-111111111102",
  period: "monthly",
  soft_limit_usd: 25,
};
const SWITCH_ROW = {
  scope: "model",
  target: "o1-preview",
  reason: "Deprecated high-cost reasoning model disabled",
};

/** Whole rows before and after, as the gateway's trigger records them. */
function auditLog(iso: (minutesAgo: number) => string): AuditEntry[] {
  const seeds: readonly (readonly [
    action: string,
    type: string,
    id: string,
    before: unknown,
    after: unknown,
    minutesAgo: number,
  ])[] = [
    [
      "update",
      "budget",
      "22222222-2222-4222-8222-222222222202",
      { ...BUDGET_ROW, hard_limit_usd: 40 },
      { ...BUDGET_ROW, hard_limit_usd: 60 },
      120,
    ],
    [
      "create",
      "alias",
      "smart",
      null,
      {
        alias: "smart",
        target_provider: "anthropic",
        target_model: "claude-sonnet-4-5",
        fallback_chain: [{ provider: "openai", model: "gpt-5.4" }],
        retry_on_statuses: [429, 503, 529],
        enabled: true,
      },
      360,
    ],
    [
      "update",
      "kill_switch",
      "33333333-3333-4333-8333-333333333302",
      { ...SWITCH_ROW, active: false },
      { ...SWITCH_ROW, active: true },
      600,
    ],
    [
      "rotate",
      "virtual_key",
      "11111111-1111-4111-8111-111111111103",
      { name: "temporal", key_prefix: "gw-tmprl-02" },
      { name: "temporal", key_prefix: "gw-tmprl-03" },
      3 * 1440,
    ],
  ];
  return seeds.map(([action, type, id, before, after, minutesAgo], index) => ({
    id: `55555555-5555-4555-8555-55555555550${String(index)}`,
    actor: index === 3 ? "admin" : "operator@example.com",
    action,
    resource_type: type,
    resource_id: id,
    diff: { before, after },
    created_at: iso(minutesAgo),
  }));
}

function heartbeats(
  iso: (minutesAgo: number) => string,
): Map<string, NonNullable<FleetHost["heartbeat"]>> {
  const hosts = {
    macbook: {
      version: "2026.12.21",
      proxy: true,
      caDays: 340,
      clis: ["claude", "codex", "agy", "muse"],
      minutesAgo: 4,
    },
    karpathy: {
      version: "2026.12.21",
      proxy: true,
      caDays: 340,
      clis: ["claude", "codex", "hermes"],
      minutesAgo: 2,
    },
    desktop: {
      version: "2026.12.02",
      proxy: false,
      caDays: 9,
      clis: ["grok", "claude"],
      minutesAgo: 3 * 1440,
    },
  };
  return new Map(
    Object.entries(hosts).map(([host, own]) => [
      host,
      {
        toolkit_version: own.version,
        proxy_enabled: own.proxy,
        ca_not_after: iso(-own.caDays * 1440),
        installed_clis: own.clis,
        last_seen_at: iso(own.minutesAgo),
      },
    ]),
  );
}

/** Adds live usage to the policy seeds, the way the gateway's lists do. */
export function buildFixtureLedger(
  policies: Policies,
  events: readonly FixtureEvent[],
  iso: (minutesAgo: number) => string,
) {
  const keys = policies.keys.map((key) => {
    const newest = events.find((event) => event.virtual_key === key.name);
    return {
      ...key,
      description: `Used by ${key.workload}`,
      tags: ["fixture"],
      expires_at: null,
      last_used_at: newest?.created_at ?? null,
      rotated_at: null,
      previous_key_expires_at: null,
      spend_24h_usd: spentSince(events, iso(1440), key.name),
      spend_mtd_usd: spentSince(
        events,
        `${iso(0).slice(0, 7)}-01T00:00:00Z`,
        key.name,
      ),
      current_rpm: Math.round((key.rpm_limit ?? 0) * (key.enabled ? 0.35 : 0)),
      current_tpm: Math.round((key.tpm_limit ?? 0) * (key.enabled ? 0.62 : 0)),
    };
  });
  const budgets = policies.budgets.map((budget) => {
    const days = PERIOD_DAYS[budget.period];
    const name = keys.find((key) => key.id === budget.virtual_key_id)?.name;
    return {
      ...budget,
      ...standing(
        spentSince(events, iso(days * 1440), name ?? ""),
        { soft: budget.soft_limit_usd, hard: budget.hard_limit_usd },
        iso(-days * 720),
      ),
    };
  });
  const shared: SharedBudget = {
    id: "66666666-6666-4666-8666-666666666601",
    provider: null,
    period: "daily",
    soft_limit_usd: 20,
    hard_limit_usd: 40,
    created_at: iso(30 * 1440),
    updated_at: iso(3 * 1440),
    ...standing(
      spentSince(events, iso(1440)),
      { soft: 20, hard: 40 },
      iso(-600),
    ),
  };
  const openAiCap: SharedBudget = {
    ...shared,
    id: "66666666-6666-4666-8666-666666666602",
    provider: "openai",
    period: "monthly",
    soft_limit_usd: 170,
    hard_limit_usd: 400,
    enforcement: {
      warning_only: false,
      billing_cycle_day: 26,
      billing_account_id: "project-fixture",
    },
    ...standing(150, { soft: 170, hard: 400 }, iso(-1440)),
  };
  return {
    ...policies,
    keys,
    budgets,
    sharedBudgets: [
      {
        ...shared,
        enforcement: {
          warning_only: true,
          billing_cycle_day: null,
          billing_account_id: null,
        },
      },
      openAiCap,
    ],
    aliases: policies.aliases.map((alias) => ({
      ...alias,
      fallback_chain:
        alias.alias === "smart"
          ? [
              { provider: "openai" as const, model: "gpt-5.4" },
              { provider: "google" as const, model: "gemini-2.5-pro" },
            ]
          : [],
      retry_on_statuses: [429, 503, 529],
    })),
    auditLog: auditLog(iso),
    heartbeats: heartbeats(iso),
  };
}
