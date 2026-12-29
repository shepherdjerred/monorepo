import { describe, expect, it } from "vitest";

import type { ModelAlias, VirtualKeyRecord } from "#modules/llm/schema.ts";

import {
  AliasFormSchema,
  aliasRequest,
  aliasToForm,
  chainOf,
} from "./alias-form.ts";
import { moveStep } from "./alias-inspector.tsx";
import { actorText, auditLine, valueText } from "./audit.ts";
import { BudgetFormSchema } from "./budget-editor.tsx";
import { budgetStanding } from "./budget-standing.ts";
import {
  createKeyRequest,
  KeyFormSchema,
  keyToForm,
  updateKeyRequest,
} from "./key-form.tsx";
import { policyCounts } from "./policy-strip.tsx";
import { buildSnippet, SNIPPET_KINDS } from "./snippets.ts";

const KEY: VirtualKeyRecord = {
  id: "11111111-1111-4111-8111-111111111101",
  name: "nightly",
  key_prefix: "gw-nightly",
  workload: "batch",
  owner: "ops",
  allowed_providers: ["openai"],
  allowed_models: ["gpt-*"],
  rpm_limit: 60,
  tpm_limit: null,
  enabled: true,
  created_at: "2026-12-01T00:00:00Z",
  revoked_at: null,
  expires_at: "2027-01-31T08:30:00Z",
};

const ALIAS: ModelAlias = {
  alias: "smart",
  target_provider: "anthropic",
  target_model: "claude-sonnet-4-5",
  fallback_provider: "openai",
  fallback_model: "gpt-5.4",
  enabled: true,
  updated_at: "2026-12-01T00:00:00Z",
};

const budget = {
  id: "b",
  virtual_key_id: KEY.id,
  period: "daily" as const,
  soft_limit_usd: 5,
  hard_limit_usd: 10,
  created_at: KEY.created_at,
  updated_at: KEY.created_at,
};

describe("budgetStanding", () => {
  it("counts reservations, as the gateway does when it refuses", () => {
    expect(
      budgetStanding({ ...budget, spent_usd: 8, reserved_usd: 2 }),
    ).toMatchObject({ used: 10, severity: "error", word: "over the cap" });
    expect(budgetStanding({ ...budget, spent_usd: 5 }).severity).toBe(
      "warning",
    );
    expect(budgetStanding({ ...budget, spent_usd: 4.99 }).severity).toBe("ok");
  });

  it("does not call unreported spend zero", () => {
    expect(budgetStanding(budget)).toMatchObject({
      used: null,
      text: "unknown / $10.00",
    });
  });

  it("treats a zero cap as spent", () => {
    expect(
      budgetStanding({
        ...budget,
        soft_limit_usd: null,
        hard_limit_usd: 0,
        spent_usd: 0,
      }).severity,
    ).toBe("error");
  });

  it("needs a cap, and a soft limit no higher", () => {
    const valid = { period: "daily", soft: "", hard: "0" };
    expect(BudgetFormSchema.safeParse(valid).success).toBe(true);
    expect(BudgetFormSchema.safeParse({ ...valid, hard: "" }).success).toBe(
      false,
    );
    expect(BudgetFormSchema.safeParse({ ...valid, soft: "1" }).success).toBe(
      false,
    );
  });
});

describe("the key form", () => {
  it("leaves an untouched expiry out, since it knows only the day", () => {
    const form = keyToForm(KEY);
    expect(updateKeyRequest(KEY, form)).not.toHaveProperty("expires_at");
    expect(
      updateKeyRequest(KEY, { ...form, expires: "2027-02-01" }).expires_at,
    ).toBe("2027-02-01T23:59:59Z");
    expect(
      updateKeyRequest(KEY, { ...form, expires: "" }).expires_at,
    ).toBeNull();
  });

  it("sends blank limits as none, and refuses zero or fractions", () => {
    const form = { ...keyToForm(KEY), rpm: "" };
    expect(createKeyRequest(form)).toMatchObject({
      name: "nightly",
      rpm_limit: null,
      tpm_limit: null,
    });
    for (const rpm of ["0", "1.5", "-1", "many"]) {
      expect(KeyFormSchema.safeParse({ ...form, rpm }).success).toBe(false);
    }
    const most = { ...form, tpm: "2147483647" };
    expect(KeyFormSchema.safeParse(most).success).toBe(true);
    const above = KeyFormSchema.safeParse({ ...form, tpm: "2147483648" });
    expect(above.error?.issues.map(({ message }) => message)).toEqual([
      "Enter 2,147,483,647 or less, or leave it blank for no limit.",
    ]);
  });
});

describe("the alias form", () => {
  it("reads the older single fallback as a chain of one", () => {
    const one = [{ provider: "openai", model: "gpt-5.4" }];
    expect(chainOf(ALIAS)).toEqual(one);
    expect(chainOf({ ...ALIAS, fallback_chain: [] })).toEqual(one);
    expect(
      chainOf({ ...ALIAS, fallback_provider: null, fallback_model: null }),
    ).toEqual([]);
  });

  it("sends the first fallback both ways, and clears both", () => {
    const form = aliasToForm(ALIAS);
    expect(aliasRequest(form)).toMatchObject({
      fallback_provider: "openai",
      fallback_model: "gpt-5.4",
      fallback_chain: [{ provider: "openai", model: "gpt-5.4" }],
    });
    expect(aliasRequest({ ...form, chain: [] })).toMatchObject({
      fallback_provider: null,
      fallback_model: null,
      fallback_chain: [],
    });
  });

  it("refuses a step without a model and a target on a retired provider", () => {
    const form = aliasToForm(ALIAS);
    expect(AliasFormSchema.safeParse(form).success).toBe(true);
    for (const wrong of [
      { alias: "two words" },
      { target: { provider: "kimi", model: "k2" } },
      { chain: [{ provider: "openai", model: "" }] },
    ]) {
      expect(AliasFormSchema.safeParse({ ...form, ...wrong }).success).toBe(
        false,
      );
    }
  });

  it("moves a step without losing one", () => {
    const [a, b, c] = ["a", "b", "c"].map((model) => ({
      provider: "openai",
      model,
    }));
    if (a === undefined || b === undefined || c === undefined) {
      throw new Error("three steps");
    }
    expect(moveStep([a, b, c], 2, -1)).toEqual([a, c, b]);
    expect(moveStep([a, b, c], 0, 1)).toEqual([b, a, c]);
  });
});

describe("the change log", () => {
  it("presents a named actor as a claim", () => {
    expect(actorText("operator@example.com")).toBe(
      "operator@example.com (claimed)",
    );
    expect(actorText("admin")).toBe("an admin token");
    expect(actorText("unattributed")).toBe("unknown (not recorded)");
  });

  const keyName = (id: string) => (id === KEY.id ? KEY.name : id);
  const entry = {
    id: "55555555-5555-4555-8555-555555555501",
    actor: "admin",
    resource_id: "b",
    created_at: KEY.created_at,
  };

  it("names a budget by its key and lists only what changed", () => {
    expect(
      auditLine(
        {
          ...entry,
          action: "update",
          resource_type: "budget",
          diff: { before: budget, after: { ...budget, soft_limit_usd: null } },
        },
        keyName,
      ),
    ).toEqual({
      action: "Changed",
      resource: "budget",
      name: "daily for nightly",
      fields: [{ label: "soft limit usd", before: "5", after: "none" }],
      changed: true,
    });
  });

  it("still names an entry of a kind or shape it does not know", () => {
    expect(
      auditLine(
        {
          ...entry,
          action: "archive",
          resource_type: "price_table",
          diff: "opaque",
        },
        keyName,
      ),
    ).toMatchObject({
      action: "archive",
      resource: "price table",
      name: "b",
      fields: [],
    });
  });

  it("writes route targets and lists as text", () => {
    expect(valueText([{ provider: "xai", model: "grok-3" }])).toBe(
      "xai/grok-3",
    );
    expect(valueText([])).toBe("none");
    expect(valueText(false)).toBe("no");
  });
});

describe("policyCounts", () => {
  it("counts only keys that work, and knows when budgets are unknown", () => {
    const disabled = { ...KEY, id: "other", enabled: false };
    const spent = [{ ...budget, spent_usd: 12 }];
    expect(policyCounts([KEY, disabled], spent, [])).toMatchObject({
      live: 1,
      unbudgeted: 0,
      unlimited: 0,
      over: 1,
    });
    expect(policyCounts([KEY], [], []).unbudgeted).toBe(1);
    expect(policyCounts([KEY], undefined, [])).toMatchObject({
      unbudgeted: null,
    });
  });

  it("counts shared budgets, and is unknown without them", () => {
    const shared = [{ ...budget, provider: null, spent_usd: 12 }];
    expect(policyCounts([KEY], [], shared).over).toBe(1);
    expect(policyCounts([KEY], [], undefined).over).toBeUndefined();
  });
});

describe("snippets", () => {
  it("point at a variable, never at a secret", () => {
    for (const { value } of SNIPPET_KINDS) {
      const code = buildSnippet(value, { workload: "it's", model: "gpt-5.4" });
      expect(code).toContain("LLM_GATEWAY_");
      expect(code).not.toContain("gw-");
    }
  });
});
