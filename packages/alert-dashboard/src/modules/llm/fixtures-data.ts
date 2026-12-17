import type {
  BudgetPeriod,
  BudgetPolicy,
  KillSwitch,
  ModelAlias,
  Provider,
  ProviderPriority,
  QuotaSnapshot,
  VirtualKeyRecord,
} from "./schema.ts";

export const KEY_IDS = {
  hermes: "11111111-1111-4111-8111-111111111101",
  scoutForLol: "11111111-1111-4111-8111-111111111102",
  temporal: "11111111-1111-4111-8111-111111111103",
  streambot: "11111111-1111-4111-8111-111111111104",
  stormBrain: "11111111-1111-4111-8111-111111111105",
  tasknotesServer: "11111111-1111-4111-8111-111111111106",
} as const;

export function sha256Placeholder(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

type KeySeed = readonly [
  id: string,
  name: string,
  prefix: string,
  seed: string,
  workload: string,
  providers: readonly Provider[],
  models: readonly string[],
  rpm: number,
  tpm: number,
  ageDays: number,
  enabled?: boolean,
];

type BudgetSeed = readonly [
  id: string,
  keyId: string,
  period: BudgetPeriod,
  soft: number,
  hard: number,
  ageDays: number,
];

export function buildFixturePolicies(iso: (minutesAgo: number) => string): {
  keys: VirtualKeyRecord[];
  budgets: BudgetPolicy[];
  aliases: ModelAlias[];
  killSwitches: KillSwitch[];
} {
  const keySeeds: readonly KeySeed[] = [
    [
      KEY_IDS.hermes,
      "hermes",
      "gw-hermes-01",
      "a",
      "agent-runtime",
      ["anthropic", "openai", "google"],
      ["claude-sonnet-4-5", "gpt-5.4", "gemini-2.5-pro"],
      120,
      250_000,
      14,
    ],
    [
      KEY_IDS.scoutForLol,
      "scout-for-lol",
      "gw-scout-02",
      "b",
      "match-analysis",
      ["openai", "anthropic"],
      ["gpt-5.4", "gpt-5.4-mini", "claude-sonnet-4-5"],
      60,
      150_000,
      21,
    ],
    [
      KEY_IDS.temporal,
      "temporal",
      "gw-tmprl-03",
      "c",
      "workflow-activities",
      ["anthropic", "openai", "groq"],
      ["claude-sonnet-4-5", "gpt-5.4", "llama-3.3-70b-versatile"],
      180,
      400_000,
      30,
    ],
    [
      KEY_IDS.streambot,
      "streambot",
      "gw-strm-04",
      "d",
      "twitch-chat-copilot",
      ["groq", "openai"],
      ["llama-3.3-70b-versatile", "gpt-5.4-mini"],
      30,
      60_000,
      10,
    ],
    [
      KEY_IDS.stormBrain,
      "storm-brain",
      "gw-storm-05",
      "e",
      "minecraft-npc-ai",
      ["openai", "groq", "xai"],
      ["gpt-5.4-mini", "llama-3.3-70b-versatile", "grok-3-mini"],
      45,
      80_000,
      7,
    ],
    [
      KEY_IDS.tasknotesServer,
      "tasknotes-server",
      "gw-tasks-06",
      "f",
      "task-triage",
      ["anthropic", "google"],
      ["claude-haiku-4-5", "gemini-2.5-flash"],
      30,
      50_000,
      5,
      false,
    ],
  ];

  const keys: VirtualKeyRecord[] = keySeeds.map(
    ([
      id,
      name,
      prefix,
      seed,
      workload,
      providers,
      models,
      rpm,
      tpm,
      ageDays,
      enabled,
    ]) => ({
      id,
      name,
      key_prefix: prefix,
      key_hash: sha256Placeholder(seed),
      workload,
      owner: "jerred",
      allowed_providers: [...providers],
      allowed_models: [...models],
      rpm_limit: rpm,
      tpm_limit: tpm,
      enabled: enabled ?? true,
      created_at: iso(ageDays * 24 * 60),
      revoked_at: null,
    }),
  );

  const budgetSeeds: readonly BudgetSeed[] = [
    [
      "22222222-2222-4222-8222-222222222201",
      KEY_IDS.hermes,
      "daily",
      5,
      15,
      14,
    ],
    [
      "22222222-2222-4222-8222-222222222202",
      KEY_IDS.scoutForLol,
      "monthly",
      25,
      60,
      21,
    ],
    [
      "22222222-2222-4222-8222-222222222203",
      KEY_IDS.temporal,
      "daily",
      10,
      30,
      30,
    ],
    [
      "22222222-2222-4222-8222-222222222204",
      KEY_IDS.streambot,
      "daily",
      2,
      8,
      10,
    ],
    [
      "22222222-2222-4222-8222-222222222205",
      KEY_IDS.stormBrain,
      "weekly",
      10,
      25,
      7,
    ],
    [
      "22222222-2222-4222-8222-222222222206",
      KEY_IDS.tasknotesServer,
      "monthly",
      5,
      15,
      5,
    ],
  ];

  const budgets: BudgetPolicy[] = budgetSeeds.map(
    ([id, keyId, period, soft, hard, ageDays]) => ({
      id,
      virtual_key_id: keyId,
      period,
      soft_limit_usd: soft,
      hard_limit_usd: hard,
      created_at: iso(ageDays * 24 * 60),
      updated_at: iso(120),
    }),
  );

  const aliases: ModelAlias[] = [
    {
      alias: "smart",
      target_provider: "anthropic",
      target_model: "claude-sonnet-4-5",
      fallback_provider: "openai",
      fallback_model: "gpt-5.4",
      enabled: true,
      updated_at: iso(360),
    },
    {
      alias: "fast",
      target_provider: "groq",
      target_model: "llama-3.3-70b-versatile",
      fallback_provider: "google",
      fallback_model: "gemini-2.5-flash",
      enabled: true,
      updated_at: iso(720),
    },
    {
      alias: "reasoning",
      target_provider: "openai",
      target_model: "o3",
      fallback_provider: "anthropic",
      fallback_model: "claude-opus-4-5",
      enabled: true,
      updated_at: iso(1440),
    },
    {
      alias: "coding",
      target_provider: "anthropic",
      target_model: "claude-sonnet-4-5",
      fallback_provider: "xai",
      fallback_model: "grok-3",
      enabled: true,
      updated_at: iso(1800),
    },
  ];

  const killSwitches: KillSwitch[] = [
    {
      id: "33333333-3333-4333-8333-333333333301",
      scope: "global",
      target: "all",
      reason: "Normal gateway operations",
      active: false,
      updated_at: iso(1440),
    },
    {
      id: "33333333-3333-4333-8333-333333333302",
      scope: "model",
      target: "o1-preview",
      reason: "Deprecated high-cost reasoning model disabled",
      active: true,
      updated_at: iso(600),
    },
  ];

  return { keys, budgets, aliases, killSwitches };
}

export function buildFixtureQuotasAndPriorities(
  iso: (minutesAgo: number) => string,
  isoFuture: (minutesAhead: number) => string,
): { quotas: QuotaSnapshot[]; priorities: ProviderPriority[] } {
  const quotas: QuotaSnapshot[] = [
    {
      provider: "anthropic",
      account_key: "personal-claude",
      source_cli: "claude",
      host: "macbook",
      plan_tier: "Max 20x",
      credits_balance: null,
      captured_at: iso(2),
      windows: [
        {
          window_id: "5h",
          window_label: "5-hour session",
          window_kind: "rolling",
          used_percent: 42.5,
          resets_at: isoFuture(175),
        },
        {
          window_id: "7d_all",
          window_label: "7-day all models",
          window_kind: "rolling",
          used_percent: 31,
          resets_at: isoFuture(4 * 24 * 60),
        },
        {
          window_id: "7d_sonnet",
          window_label: "7-day Sonnet",
          window_kind: "rolling",
          used_percent: 18.4,
          resets_at: isoFuture(4 * 24 * 60),
        },
      ],
    },
    {
      provider: "openai",
      account_key: "personal-codex",
      source_cli: "codex",
      host: "karpathy",
      plan_tier: "Pro",
      credits_balance: "$48.50",
      captured_at: iso(3),
      windows: [
        {
          window_id: "5h",
          window_label: "5-hour window",
          window_kind: "rolling",
          used_percent: 64,
          resets_at: isoFuture(110),
        },
        {
          window_id: "7d",
          window_label: "7-day window",
          window_kind: "rolling",
          used_percent: 29.2,
          resets_at: isoFuture(5 * 24 * 60),
        },
      ],
    },
    {
      provider: "google",
      account_key: "personal-agy",
      source_cli: "agy",
      host: "macbook",
      plan_tier: "Ultra",
      credits_balance: null,
      captured_at: iso(4),
      windows: [
        {
          window_id: "gemini_pro",
          window_label: "Gemini 3 Pro",
          window_kind: "rolling",
          used_percent: 22,
          resets_at: isoFuture(210),
        },
        {
          window_id: "claude_agy",
          window_label: "Claude via AGY",
          window_kind: "rolling",
          used_percent: 55,
          resets_at: isoFuture(210),
        },
      ],
    },
    {
      provider: "xai",
      account_key: "personal-grok",
      source_cli: "grok",
      host: "desktop",
      plan_tier: "SuperGrok",
      credits_balance: "$19.00",
      captured_at: iso(6),
      windows: [
        {
          window_id: "2h",
          window_label: "2-hour window",
          window_kind: "rolling",
          used_percent: 15,
          resets_at: isoFuture(95),
        },
      ],
    },
    {
      provider: "meta",
      account_key: "personal-muse",
      source_cli: "muse",
      host: "desktop",
      plan_tier: "Free",
      credits_balance: null,
      captured_at: iso(8),
      windows: [
        {
          window_id: "daily",
          window_label: "Daily quota",
          window_kind: "daily",
          used_percent: 12,
          resets_at: isoFuture(14 * 60),
        },
      ],
    },
  ];

  const priorityOrder: readonly Provider[] = [
    "anthropic",
    "openai",
    "google",
    "groq",
    "xai",
    "meta",
    "moonshot",
  ];
  const priorities: ProviderPriority[] = priorityOrder.map((provider, idx) => ({
    provider,
    priority: idx + 1,
    updated_at: iso(1440),
  }));

  return { quotas, priorities };
}
