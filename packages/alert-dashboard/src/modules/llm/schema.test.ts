import { describe, expect, it } from "vitest";

import {
  AliasSlugSchema,
  ArchiveKeyQuerySchema,
  BillingModeSchema,
  BudgetPeriodSchema,
  BudgetPolicySchema,
  CreateVirtualKeyInputSchema,
  CreateVirtualKeyResponseSchema,
  KillSwitchSchema,
  KillSwitchScopeSchema,
  ModelAliasSchema,
  ProviderPrioritySchema,
  ProviderSchema,
  QuotaSnapshotSchema,
  QuotaWindowSchema,
  SetPriorityRequestSchema,
  SpendQuerySchema,
  SpendSummaryRowSchema,
  ToggleKeyRequestSchema,
  ToggleKeyResponseSchema,
  TraceArchiveRowSchema,
  TraceIdParamSchema,
  TracePayloadHydrationSchema,
  TracesQuerySchema,
  UpsertAliasRequestSchema,
  UpsertBudgetRequestSchema,
  UpsertKillSwitchRequestSchema,
  VirtualKeyRecordSchema,
} from "./schema.ts";

const UUID_1 = "11111111-1111-4111-8111-111111111101";
const UUID_2 = "22222222-2222-4222-8222-222222222202";
const TS = "2026-12-16T06:00:00Z";

describe("LLM Gateway enum and virtual key schemas", () => {
  it("validates providers, billing modes, budget periods, and kill switch scopes", () => {
    for (const provider of [
      "openai",
      "anthropic",
      "google",
      "groq",
      "xai",
      "meta",
    ]) {
      expect(ProviderSchema.parse(provider)).toBe(provider);
    }
    expect(() => ProviderSchema.parse("bedrock")).toThrow();

    expect(BillingModeSchema.parse("api")).toBe("api");
    expect(BillingModeSchema.parse("subscription")).toBe("subscription");
    expect(() => BillingModeSchema.parse("prepaid")).toThrow();

    expect(BudgetPeriodSchema.parse("daily")).toBe("daily");
    expect(BudgetPeriodSchema.parse("weekly")).toBe("weekly");
    expect(BudgetPeriodSchema.parse("monthly")).toBe("monthly");
    expect(() => BudgetPeriodSchema.parse("yearly")).toThrow();

    expect(KillSwitchScopeSchema.parse("virtual_key")).toBe("virtual_key");
    expect(() => KillSwitchScopeSchema.parse("tenant")).toThrow();
  });

  it("validates virtual key creation, response, and toggle schemas", () => {
    const input = CreateVirtualKeyInputSchema.parse({
      name: "hermes",
      workload: "agent-runtime",
      owner: "jerred",
      allowed_providers: ["anthropic", "openai"],
      allowed_models: ["claude-sonnet-4-5", "gpt-5.4"],
      rpm_limit: 60,
      tpm_limit: 120_000,
    });
    expect(input.name).toBe("hermes");

    expect(() =>
      CreateVirtualKeyInputSchema.parse({
        name: "   ",
        workload: "cli",
        owner: "jerred",
        allowed_providers: [],
        allowed_models: [],
      }),
    ).toThrow();

    const keyRecord = VirtualKeyRecordSchema.parse({
      id: UUID_1,
      name: "hermes",
      key_prefix: "gw_hermes_",
      key_hash: "a".repeat(64),
      workload: "agent-runtime",
      owner: "jerred",
      allowed_providers: ["anthropic"],
      allowed_models: ["claude-sonnet-4-5"],
      rpm_limit: 60,
      tpm_limit: null,
      enabled: true,
      created_at: TS,
      revoked_at: null,
    });
    expect(keyRecord.enabled).toBe(true);
    const { key_hash: _hash, ...withoutHash } = keyRecord;
    expect(VirtualKeyRecordSchema.parse(withoutHash).id).toBe(UUID_1);

    const created = CreateVirtualKeyResponseSchema.parse({
      key: keyRecord,
      plaintext_key: "gw_hermes_secret_token",
    });
    expect(created.plaintext_key).toBe("gw_hermes_secret_token");

    expect(ToggleKeyRequestSchema.parse({})).toEqual({});
    expect(ToggleKeyRequestSchema.parse({ enabled: false })).toEqual({
      enabled: false,
    });
    expect(() => ToggleKeyRequestSchema.parse({ enabled: "no" })).toThrow();

    expect(
      ToggleKeyResponseSchema.parse({ id: UUID_1, enabled: false }),
    ).toEqual({ id: UUID_1, enabled: false });
  });
});

describe("LLM Gateway policy schemas", () => {
  it("validates budgets, aliases, and kill switches", () => {
    const budgetReq = UpsertBudgetRequestSchema.parse({
      virtual_key_id: UUID_1,
      period: "daily",
      soft_limit_usd: 5,
      hard_limit_usd: 15,
    });
    expect(budgetReq.hard_limit_usd).toBe(15);

    expect(() =>
      UpsertBudgetRequestSchema.parse({
        virtual_key_id: "not-a-uuid",
        period: "daily",
        hard_limit_usd: -1,
      }),
    ).toThrow();

    expect(() =>
      UpsertBudgetRequestSchema.parse({
        virtual_key_id: UUID_1,
        period: "daily",
        soft_limit_usd: 20,
        hard_limit_usd: 15,
      }),
    ).toThrow(/Soft limit cannot exceed hard limit/u);

    const policy = BudgetPolicySchema.parse({
      id: UUID_2,
      virtual_key_id: UUID_1,
      period: "monthly",
      soft_limit_usd: null,
      hard_limit_usd: 100,
      created_at: TS,
      updated_at: TS,
    });
    expect(policy.soft_limit_usd).toBeNull();
    expect(() =>
      BudgetPolicySchema.parse({
        id: UUID_2,
        virtual_key_id: UUID_1,
        period: "monthly",
        soft_limit_usd: 120,
        hard_limit_usd: 100,
        created_at: TS,
        updated_at: TS,
      }),
    ).toThrow(/Soft limit cannot exceed hard limit/u);

    const aliasReq = UpsertAliasRequestSchema.parse({
      alias: "smart",
      target_provider: "anthropic",
      target_model: "claude-sonnet-4-5",
      fallback_provider: "openai",
      fallback_model: "gpt-5.4",
      enabled: true,
    });
    expect(aliasReq.alias).toBe("smart");

    const alias = ModelAliasSchema.parse({
      alias: "smart",
      target_provider: "anthropic",
      target_model: "claude-sonnet-4-5",
      fallback_provider: null,
      fallback_model: null,
      enabled: true,
      updated_at: TS,
    });
    expect(alias.enabled).toBe(true);
    expect(
      ModelAliasSchema.parse({
        ...alias,
        target_provider: "moonshot",
        fallback_provider: "kimi",
      }),
    ).toMatchObject({ target_provider: "moonshot", fallback_provider: "kimi" });
    expect(
      UpsertAliasRequestSchema.safeParse({
        ...aliasReq,
        target_provider: "moonshot",
      }).success,
    ).toBe(false);

    expect(AliasSlugSchema.parse("smart-v2.1_beta")).toBe("smart-v2.1_beta");
    expect(() => AliasSlugSchema.parse("bad/slug")).toThrow();
    expect(() =>
      UpsertAliasRequestSchema.parse({
        alias: "bad/slug",
        target_provider: "anthropic",
        target_model: "claude-sonnet-4-5",
      }),
    ).toThrow();

    const ksReq = UpsertKillSwitchRequestSchema.parse({
      scope: "provider",
      target: "groq",
      reason: "incident",
      active: true,
    });
    expect(ksReq.active).toBe(true);
    expect(() =>
      UpsertKillSwitchRequestSchema.parse({
        scope: "provider",
        target: "   ",
        active: true,
      }),
    ).toThrow();

    const ks = KillSwitchSchema.parse({
      id: UUID_1,
      scope: "global",
      target: "all",
      reason: "",
      active: false,
      updated_at: TS,
    });
    expect(ks.active).toBe(false);
  });
});

describe("LLM Gateway quota and priority schemas", () => {
  it("validates quota snapshots, windows, and priority updates", () => {
    const quota = QuotaSnapshotSchema.parse({
      provider: "anthropic",
      account_key: "personal-claude",
      source_cli: "claude",
      host: "macbook",
      plan_tier: "Max 20x",
      credits_balance: null,
      windows: [
        {
          window_id: "5h",
          window_label: "5-hour session",
          window_kind: "rolling",
          used_percent: 42.5,
          resets_at: "2026-12-16T11:00:00+00:00",
        },
      ],
      captured_at: TS,
    });
    expect(quota.windows).toHaveLength(1);

    for (const provider of ["moonshot", "kimi", "cursor"]) {
      expect(QuotaSnapshotSchema.parse({ ...quota, provider }).provider).toBe(
        provider,
      );
    }
    expect(() =>
      QuotaSnapshotSchema.parse({ ...quota, provider: "bedrock" }),
    ).toThrow();

    expect(
      QuotaWindowSchema.parse({
        window_id: "credits",
        window_label: "Credits",
        window_kind: "credits",
        resets_at: null,
      }).used_percent,
    ).toBeNull();
    expect(
      QuotaWindowSchema.parse({
        window_id: "credits",
        window_label: "Credits",
        window_kind: "credits",
        used_percent: null,
        resets_at: null,
      }).used_percent,
    ).toBeNull();

    expect(
      QuotaSnapshotSchema.parse({
        ...quota,
        provider: "xai",
        credits_balance: 48.5,
      }).credits_balance,
    ).toBe("$48.5");
    expect(
      QuotaSnapshotSchema.parse({
        ...quota,
        credits_balance: "   ",
      }).credits_balance,
    ).toBeNull();
    expect(
      QuotaSnapshotSchema.parse({
        ...quota,
        credits_balance: undefined,
      }).credits_balance,
    ).toBeNull();
    expect(() =>
      QuotaSnapshotSchema.parse({
        ...quota,
        credits_balance: Number.NaN,
      }),
    ).toThrow();

    const priorityReq = SetPriorityRequestSchema.parse({
      provider: "anthropic",
      priority: 1,
    });
    expect(priorityReq.priority).toBe(1);
    expect(() =>
      SetPriorityRequestSchema.parse({
        provider: "anthropic",
        priority: 1.5,
      }),
    ).toThrow();

    const priority = ProviderPrioritySchema.parse({
      provider: "anthropic",
      priority: 1,
      updated_at: TS,
    });
    expect(priority.provider).toBe("anthropic");
    expect(
      ProviderPrioritySchema.parse({ ...priority, provider: "moonshot" })
        .provider,
    ).toBe("moonshot");
    expect(
      SetPriorityRequestSchema.safeParse({ ...priorityReq, provider: "kimi" })
        .success,
    ).toBe(false);
  });
});

describe("LLM Gateway trace and spend schemas", () => {
  it("validates traces, spend rows, query params, and trace payload hydration", () => {
    const traceRow = TraceArchiveRowSchema.parse({
      trace_id: "0123456789abcdef0123456789abcdef",
      span_id: "0123456789abcdef",
      parent_span_id: null,
      billing_mode: "subscription",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      caller: "hermes",
      host: "karpathy",
      session_id: "sess-1",
      subject_kind: "agent_key",
      subject_id: "hermes:karpathy",
      archive_bucket: "llm-archive",
      archive_key:
        "llm-archive/v1/2026/12/16/0123456789abcdef0123456789abcdef/0123456789abcdef.json.gz",
      sha256: "b".repeat(64),
      compressed_bytes: 512,
      uncompressed_bytes: 2048,
      input_tokens: 1200,
      output_tokens: 340,
      cost_usd: 0,
      status_code: 200,
      started_at: TS,
    });
    expect(traceRow.billing_mode).toBe("subscription");
    expect(
      TraceArchiveRowSchema.parse({ ...traceRow, provider: "moonshot" })
        .provider,
    ).toBe("moonshot");
    expect(TracesQuerySchema.parse({ provider: "kimi" }).provider).toBe("kimi");
    expect(
      TraceArchiveRowSchema.safeParse({ ...traceRow, provider: "bedrock" })
        .success,
    ).toBe(false);

    const spendRow = SpendSummaryRowSchema.parse({
      caller: "scout-for-lol",
      provider: "openai",
      billing_mode: "api",
      total_cost_usd: 12.34,
      total_input_tokens: 100_000,
      total_output_tokens: 25_000,
      request_count: 42,
    });
    expect(spendRow.request_count).toBe(42);

    const hydrated = TracePayloadHydrationSchema.parse({
      trace_id: traceRow.trace_id,
      source: "both",
      archive_object: {
        requestHeaders: { authorization: "[REDACTED]" },
        requestBody: { messages: [] },
      },
      tempo_trace: { traceId: traceRow.trace_id, spans: [] },
      summary: traceRow,
    });
    expect(hydrated.source).toBe("both");

    const summaryOnly = TracePayloadHydrationSchema.parse({
      trace_id: traceRow.trace_id,
      source: "none",
      archive_object: null,
      tempo_trace: null,
      summary: traceRow,
    });
    expect(summaryOnly.source).toBe("none");

    expect(TraceIdParamSchema.parse("0123456789abcdef0123456789abcdef")).toBe(
      "0123456789abcdef0123456789abcdef",
    );
    expect(() => TraceIdParamSchema.parse("../etc/passwd")).toThrow();

    expect(
      TracesQuerySchema.parse({
        limit: "50",
        provider: "openai",
        billing_mode: "api",
      }),
    ).toEqual({
      limit: 50,
      provider: "openai",
      billing_mode: "api",
    });
    expect(() => TracesQuerySchema.parse({ limit: "0" })).toThrow();

    expect(SpendQuerySchema.parse({ since: TS })).toEqual({ since: TS });
    expect(() => SpendQuerySchema.parse({ since: "yesterday" })).toThrow();

    expect(
      ArchiveKeyQuerySchema.parse("llm-archive/v1/2026/12/16/t1/s1.json.gz"),
    ).toBe("llm-archive/v1/2026/12/16/t1/s1.json.gz");
    expect(() => ArchiveKeyQuerySchema.parse("../secret.json")).toThrow();
    expect(() => ArchiveKeyQuerySchema.parse("/abs/path.json")).toThrow();
  });
});
