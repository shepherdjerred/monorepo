import { expect, test } from "vitest";
import type { LiveVirtualKeysState } from "@shepherdjerred/llm-policy/live";
import {
  declaredSettings,
  hasPendingChanges,
  planVirtualKeys,
} from "@shepherdjerred/llm-policy/plan";
import { VirtualKeysDesiredStateSchema } from "@shepherdjerred/llm-policy/schema";

const limits = {
  daily: { softUsd: 1, hardUsd: 3 },
  monthly: { softUsd: 5, hardUsd: 12 },
};
const desired = VirtualKeysDesiredStateSchema.parse({
  sharedBudgets: [{ scope: "openai", budgets: limits }],
  keys: [
    {
      name: "worker",
      workload: "worker",
      owner: "jerred",
      description: "A worker",
      providers: ["openai", "anthropic"],
      models: ["gpt-6-luna", "claude-*"],
      rpmLimit: 30,
      tpmLimit: 1000,
      budgets: limits,
      onePassword: { item: "worker-llm-gateway", field: "KEY" },
    },
  ],
  legacyKeys: [{ name: "shared", reason: "still in use" }],
});
const [declared] = desired.keys;
if (declared === undefined) throw new Error("fixture has no key");

function budget(id: string, period: "daily" | "weekly" | "monthly") {
  const { softUsd, hardUsd } =
    period === "daily" ? limits.daily : limits.monthly;
  return { id, period, soft_limit_usd: softUsd, hard_limit_usd: hardUsd };
}

const liveKey = {
  id: "k1",
  name: "worker",
  ...declaredSettings(declared),
  allowed_providers: ["anthropic", "openai"],
  allowed_models: ["claude-*", "gpt-6-luna"],
  enabled: true,
};
const matching: LiveVirtualKeysState = {
  keys: [liveKey],
  budgets: [
    { ...budget("b1", "daily"), virtual_key_id: "k1" },
    { ...budget("b2", "monthly"), virtual_key_id: "k1" },
  ],
  sharedBudgets: [
    { ...budget("s1", "daily"), provider: "openai" },
    { ...budget("s2", "monthly"), provider: "openai" },
  ],
};
const EMPTY: LiveVirtualKeysState = {
  keys: [],
  budgets: [],
  sharedBudgets: [],
};

test("a matching gateway has nothing to change, whatever the list order", () => {
  const plan = planVirtualKeys(desired, matching);
  expect(Object.values(plan).flat()).toEqual([]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test("an empty gateway needs every key and shared budget", () => {
  const plan = planVirtualKeys(desired, EMPTY);
  expect(plan.create.map((key) => key.name)).toEqual(["worker"]);
  expect(plan.keyBudgets).toEqual([]);
  expect(plan.sharedBudgets).toMatchObject([
    { target: "openai", period: "daily", live: null },
    { target: "openai", period: "monthly", live: null },
  ]);
});

test("changed settings and budgets name both values", () => {
  const plan = planVirtualKeys(desired, {
    ...matching,
    keys: [{ ...liveKey, rpm_limit: null, allowed_models: [] }],
    budgets: matching.budgets.slice(0, 1),
  });
  expect(plan.update).toEqual([
    {
      id: "k1",
      name: "worker",
      changes: [
        {
          field: "allowed_models",
          live: [],
          declared: ["gpt-6-luna", "claude-*"],
        },
        { field: "rpm_limit", live: null, declared: 30 },
      ],
    },
  ]);
  expect(plan.keyBudgets).toEqual([
    {
      keyId: "k1",
      target: "worker",
      period: "monthly",
      live: null,
      declared: limits.monthly,
    },
  ]);
});

test("a period without a declared budget is not set, and a live one is undeclared", () => {
  const monthlyOnly = {
    ...desired,
    keys: [{ ...declared, budgets: { monthly: limits.monthly } }],
  };
  const plan = planVirtualKeys(monthlyOnly, matching);
  expect(plan.keyBudgets).toEqual([]);
  expect(plan.undeclaredKeyBudgets.map((entry) => entry.id)).toEqual(["b1"]);
  expect(
    planVirtualKeys(monthlyOnly, { ...matching, budgets: [] }).keyBudgets,
  ).toMatchObject([{ period: "monthly", live: null }]);
});

test("undeclared and disabled items are reported, not counted as changes", () => {
  const plan = planVirtualKeys(desired, {
    keys: [
      { ...liveKey, enabled: false },
      { ...liveKey, id: "k2", name: "old" },
    ],
    budgets: [
      ...matching.budgets,
      { ...budget("b3", "weekly"), virtual_key_id: "k1" },
      { ...budget("b4", "daily"), virtual_key_id: "k2" },
    ],
    sharedBudgets: [
      ...matching.sharedBudgets,
      { ...budget("s3", "daily"), provider: null },
    ],
  });
  expect(plan.create).toEqual([]);
  expect(plan.disabled).toEqual([{ id: "k1", name: "worker" }]);
  expect(plan.undeclaredKeys).toMatchObject([{ id: "k2", name: "old" }]);
  // Deleting a key deletes its budgets, so an undeclared key's are not listed.
  expect(plan.undeclaredKeyBudgets.map((entry) => entry.id)).toEqual(["b3"]);
  expect(plan.undeclaredSharedBudgets).toMatchObject([
    { id: "s3", target: "all" },
  ]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test("a legacy key is named with its reason and is not undeclared", () => {
  const plan = planVirtualKeys(desired, {
    ...matching,
    keys: [liveKey, { ...liveKey, id: "k3", name: "shared" }],
    budgets: [
      ...matching.budgets,
      { ...budget("b5", "daily"), virtual_key_id: "k3" },
    ],
  });
  expect(plan.legacyKeys).toMatchObject([
    { id: "k3", name: "shared", reason: "still in use", enabled: true },
  ]);
  expect(plan.undeclaredKeys).toEqual([]);
  expect(plan.undeclaredKeyBudgets).toEqual([]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test.each([
  ["missing", EMPTY, null],
  ["changed", { ...matching, keys: [{ ...liveKey, rpm_limit: 1 }] }, "k1"],
])("a blocked key that is %s is only reported", (_, live, id) => {
  const blocked = {
    ...desired,
    sharedBudgets: [],
    keys: [{ ...declared, cutoverBlocker: "needs a budget" }],
  };
  const plan = planVirtualKeys(blocked, { ...live, budgets: [] });
  expect(plan.blocked).toEqual([
    { name: "worker", reason: "needs a budget", id },
  ]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test("a blocked key's existing budgets are never marked undeclared for pruning", () => {
  const blocked = {
    ...desired,
    sharedBudgets: [],
    keys: [{ ...declared, cutoverBlocker: "needs a budget" }],
  };
  const plan = planVirtualKeys(blocked, {
    ...matching,
    budgets: [
      ...matching.budgets,
      { ...budget("b-weekly", "weekly"), virtual_key_id: "k1" },
    ],
  });
  expect(plan.blocked).toEqual([
    { name: "worker", reason: "needs a budget", id: "k1" },
  ]);
  expect(plan.undeclaredKeyBudgets).toEqual([]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test("treats models: all and wildcard lists as equivalent to empty lists", () => {
  const allModelsKey = { ...declared, models: "all" as const };
  expect(declaredSettings(allModelsKey).allowed_models).toEqual([]);
  const plan = planVirtualKeys(
    { ...desired, keys: [allModelsKey] },
    {
      ...matching,
      keys: [{ ...liveKey, allowed_models: ["*"] }],
    },
  );
  expect(plan.update).toEqual([]);
  expect(hasPendingChanges(plan)).toBe(false);
});

test("detects shared budget enforcement changes and preserves lastUsedAt on unmanaged keys", () => {
  const desiredWithEnforcement = VirtualKeysDesiredStateSchema.parse({
    sharedBudgets: [
      {
        scope: "openai",
        budgets: {
          daily: {
            softUsd: 1,
            hardUsd: 3,
            enforcement: {
              warning_only: true,
            },
          },
          monthly: {
            softUsd: 5,
            hardUsd: 12,
            enforcement: {
              warning_only: false,
              billing_cycle_day: 15,
              billing_account_id: "acct-1",
            },
          },
        },
      },
    ],
    keys: [],
    legacyKeys: [],
  });

  const matchingLive: LiveVirtualKeysState = {
    keys: [
      {
        ...liveKey,
        id: "k-unmanaged",
        name: "ad-hoc",
        last_used_at: "2026-05-01T00:00:00Z",
      },
    ],
    budgets: [],
    sharedBudgets: [
      {
        ...budget("s-match-daily", "daily"),
        provider: "openai",
        enforcement: {
          warning_only: true,
        },
      },
      {
        ...budget("s-match-monthly", "monthly"),
        provider: "openai",
        enforcement: {
          warning_only: false,
          billing_cycle_day: 15,
          billing_account_id: "acct-1",
        },
      },
    ],
  };

  const noDiff = planVirtualKeys(desiredWithEnforcement, matchingLive);
  expect(noDiff.sharedBudgets).toEqual([]);
  expect(noDiff.undeclaredKeys).toEqual([
    {
      id: "k-unmanaged",
      name: "ad-hoc",
      workload: "worker",
      enabled: true,
      lastUsedAt: "2026-05-01T00:00:00Z",
    },
  ]);
  expect(hasPendingChanges(noDiff)).toBe(false);

  const warningDiff = planVirtualKeys(desiredWithEnforcement, {
    ...matchingLive,
    sharedBudgets: [
      {
        ...budget("s-warn", "daily"),
        provider: "openai",
        enforcement: {
          warning_only: false,
        },
      },
      matchingLive.sharedBudgets[1]!,
    ],
  });
  expect(warningDiff.sharedBudgets).toHaveLength(1);
  expect(warningDiff.sharedBudgets[0]?.live).toEqual({
    softUsd: 1,
    hardUsd: 3,
  });
  expect(hasPendingChanges(warningDiff)).toBe(true);

  const cycleDiff = planVirtualKeys(desiredWithEnforcement, {
    ...matchingLive,
    sharedBudgets: [
      matchingLive.sharedBudgets[0]!,
      {
        ...budget("s-cycle", "monthly"),
        provider: "openai",
        enforcement: {
          warning_only: false,
          billing_cycle_day: 1,
          billing_account_id: "acct-1",
        },
      },
    ],
  });
  expect(cycleDiff.sharedBudgets).toHaveLength(1);
  expect(cycleDiff.sharedBudgets[0]?.live?.enforcement).toEqual({
    warning_only: false,
    billing_cycle_day: 1,
    billing_account_id: "acct-1",
  });

  const accountDiff = planVirtualKeys(desiredWithEnforcement, {
    ...matchingLive,
    sharedBudgets: [
      matchingLive.sharedBudgets[0]!,
      {
        ...budget("s-acct", "monthly"),
        provider: "openai",
        enforcement: {
          warning_only: false,
          billing_cycle_day: 15,
          billing_account_id: "acct-2",
        },
      },
    ],
  });
  expect(accountDiff.sharedBudgets).toHaveLength(1);
});

test("hasPendingChanges returns true for each pending change category independently", () => {
  const emptyPlan = planVirtualKeys(desired, matching);
  expect(hasPendingChanges(emptyPlan)).toBe(false);
  expect(hasPendingChanges({ ...emptyPlan, create: [declared] })).toBe(true);
  expect(
    hasPendingChanges({
      ...emptyPlan,
      update: [{ id: "k1", name: "worker", changes: [] }],
    }),
  ).toBe(true);
  expect(
    hasPendingChanges({
      ...emptyPlan,
      keyBudgets: [
        {
          keyId: "k1",
          target: "worker",
          period: "daily",
          live: null,
          declared: limits.daily,
        },
      ],
    }),
  ).toBe(true);
  expect(
    hasPendingChanges({
      ...emptyPlan,
      sharedBudgets: [
        {
          target: "openai",
          period: "daily",
          live: null,
          declared: limits.daily,
        },
      ],
    }),
  ).toBe(true);
});
