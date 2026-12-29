import type {
  BudgetPeriod,
  LiveVirtualKey,
  LiveVirtualKeysState,
} from "./live.ts";
import type {
  BudgetLimits,
  SharedBudgetDeclaration,
  SharedBudgetEnforcement,
  VirtualKeyDeclaration,
  VirtualKeysDesiredState,
} from "./schema.ts";

/** The gateway's own names, so a change can be sent as a `PATCH /keys/{id}` field. */
export type KeySettings = {
  readonly workload: string;
  readonly owner: string;
  readonly description: string;
  readonly allowed_providers: readonly string[];
  readonly allowed_models: readonly string[];
  readonly rpm_limit: number | null;
  readonly tpm_limit: number | null;
};

export type SettingChange = {
  readonly field: keyof KeySettings;
  readonly live: KeySettings[keyof KeySettings];
  readonly declared: KeySettings[keyof KeySettings];
};

export type LiveLimits = {
  readonly softUsd: number | null;
  readonly hardUsd: number;
  readonly enforcement?: SharedBudgetEnforcement | undefined;
};

export type BudgetChange = {
  /** A key name, or a shared budget's scope. */
  readonly target: string;
  readonly period: BudgetPeriod;
  /** Null when the budget does not exist yet. */
  readonly live: LiveLimits | null;
  readonly declared: BudgetLimits & {
    readonly enforcement?: SharedBudgetEnforcement | undefined;
  };
};

export type UndeclaredBudget = {
  readonly id: string;
  readonly target: string;
  readonly period: BudgetPeriod;
  readonly live: LiveLimits;
};

export type UndeclaredKey = {
  readonly id: string;
  readonly name: string;
  readonly workload: string;
  readonly enabled: boolean;
  readonly lastUsedAt: string | null;
};

export type LegacyKey = UndeclaredKey & { readonly reason: string };

export type BlockedKey = {
  readonly name: string;
  readonly reason: string;
  /** Null when the key does not exist. */
  readonly id: string | null;
};

export type VirtualKeysPlan = {
  readonly create: readonly VirtualKeyDeclaration[];
  readonly update: readonly {
    readonly id: string;
    readonly name: string;
    readonly changes: readonly SettingChange[];
  }[];
  /** Budgets of declared keys that exist. A key to create brings its own. */
  readonly keyBudgets: readonly (BudgetChange & { readonly keyId: string })[];
  readonly sharedBudgets: readonly BudgetChange[];
  /** Declared keys that wait for a decision. Never created or changed. */
  readonly blocked: readonly BlockedKey[];
  /** Declared keys that someone disabled. Reported only, never enabled. */
  readonly disabled: readonly { readonly id: string; readonly name: string }[];
  /** Live keys that are declared as legacy. Reported only, never deleted. */
  readonly legacyKeys: readonly LegacyKey[];
  readonly undeclaredKeys: readonly UndeclaredKey[];
  readonly undeclaredKeyBudgets: readonly UndeclaredBudget[];
  readonly undeclaredSharedBudgets: readonly UndeclaredBudget[];
};

export function declaredSettings(key: VirtualKeyDeclaration): KeySettings {
  return {
    workload: key.workload,
    owner: key.owner,
    description: key.description,
    allowed_providers: key.providers,
    allowed_models: key.models === "all" ? [] : key.models,
    rpm_limit: key.rpmLimit,
    tpm_limit: key.tpmLimit,
  };
}

/** Order does not matter, and `*` allows everything, as an empty list does. */
function canonical(value: SettingChange["live"]): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return JSON.stringify(value.includes("*") ? [] : value.toSorted());
}

const SETTING_FIELDS = [
  "workload",
  "owner",
  "description",
  "allowed_providers",
  "allowed_models",
  "rpm_limit",
  "tpm_limit",
] as const satisfies readonly (keyof KeySettings)[];

function settingChanges(
  key: VirtualKeyDeclaration,
  live: LiveVirtualKey,
): SettingChange[] {
  const declared = declaredSettings(key);
  return SETTING_FIELDS.filter(
    (field) => canonical(live[field]) !== canonical(declared[field]),
  ).map((field) => ({ field, live: live[field], declared: declared[field] }));
}

type LiveBudget = {
  readonly id: string;
  readonly period: BudgetPeriod;
  readonly soft_limit_usd: number | null;
  readonly hard_limit_usd: number;
  readonly enforcement?: SharedBudgetEnforcement | undefined;
};

function liveLimits(budget: LiveBudget): LiveLimits {
  const enforcement = budget.enforcement;
  return {
    softUsd: budget.soft_limit_usd,
    hardUsd: budget.hard_limit_usd,
    ...(enforcement?.warning_only === true ||
    enforcement?.billing_cycle_day != null
      ? { enforcement }
      : {}),
  };
}

function sameEnforcement(
  a: SharedBudgetEnforcement | undefined,
  b: SharedBudgetEnforcement | undefined,
): boolean {
  return (
    (a?.warning_only ?? false) === (b?.warning_only ?? false) &&
    (a?.billing_cycle_day ?? null) === (b?.billing_cycle_day ?? null) &&
    (a?.billing_account_id ?? null) === (b?.billing_account_id ?? null)
  );
}

function budgetChanges(
  target: string,
  declared: Partial<
    Record<"daily" | "monthly", BudgetChange["declared"] | undefined>
  >,
  live: readonly LiveBudget[],
): BudgetChange[] {
  return (["daily", "monthly"] as const).flatMap((period) => {
    const found = live.find((budget) => budget.period === period);
    const wanted = declared[period];
    if (wanted === undefined) return [];
    const current = found === undefined ? null : liveLimits(found);
    return current?.softUsd === wanted.softUsd &&
      current.hardUsd === wanted.hardUsd &&
      sameEnforcement(current.enforcement, wanted.enforcement)
      ? []
      : [{ target, period, live: current, declared: wanted }];
  });
}

function undeclaredBudgets(
  target: string,
  declared: VirtualKeyDeclaration["budgets"] | undefined,
  live: readonly LiveBudget[],
): UndeclaredBudget[] {
  return live
    .filter(
      (budget) =>
        budget.period === "weekly" || declared?.[budget.period] === undefined,
    )
    .map((budget) => ({
      id: budget.id,
      target,
      period: budget.period,
      live: liveLimits(budget),
    }));
}

function planSharedBudgets(
  desired: VirtualKeysDesiredState,
  live: LiveVirtualKeysState,
): Pick<VirtualKeysPlan, "sharedBudgets" | "undeclaredSharedBudgets"> {
  const liveFor = (scope: string) =>
    live.sharedBudgets.filter((budget) => (budget.provider ?? "all") === scope);
  const declared = new Map<string, SharedBudgetDeclaration["budgets"]>(
    desired.sharedBudgets.map((entry) => [entry.scope, entry.budgets]),
  );
  const liveScopes = new Set(
    live.sharedBudgets.map((budget) => budget.provider ?? "all"),
  );
  return {
    sharedBudgets: desired.sharedBudgets.flatMap((entry) =>
      budgetChanges(entry.scope, entry.budgets, liveFor(entry.scope)),
    ),
    undeclaredSharedBudgets: [...liveScopes].flatMap((scope) =>
      undeclaredBudgets(scope, declared.get(scope), liveFor(scope)),
    ),
  };
}

function unmanagedKey(key: LiveVirtualKey): UndeclaredKey {
  return {
    id: key.id,
    name: key.name,
    workload: key.workload,
    enabled: key.enabled,
    lastUsedAt: key.last_used_at ?? null,
  };
}

/** What would make the live gateway match the declaration. Reads nothing itself. */
export function planVirtualKeys(
  desired: VirtualKeysDesiredState,
  live: LiveVirtualKeysState,
): VirtualKeysPlan {
  const liveByName = new Map(live.keys.map((key) => [key.name, key]));
  const declaredNames = new Set(desired.keys.map((key) => key.name));
  const legacy = new Map(
    desired.legacyKeys.map((key) => [key.name, key.reason]),
  );
  const pairs = desired.keys.flatMap((key) => {
    const found = liveByName.get(key.name);
    return found === undefined
      ? []
      : [
          {
            key,
            live: found,
            budgets: live.budgets.filter(
              (budget) => budget.virtual_key_id === found.id,
            ),
          },
        ];
  });
  const open = pairs.filter((pair) => pair.key.cutoverBlocker === undefined);
  return {
    create: desired.keys.filter(
      (key) => key.cutoverBlocker === undefined && !liveByName.has(key.name),
    ),
    update: open
      .map((pair) => ({
        id: pair.live.id,
        name: pair.key.name,
        changes: settingChanges(pair.key, pair.live),
      }))
      .filter((entry) => entry.changes.length > 0),
    keyBudgets: open.flatMap((pair) =>
      budgetChanges(pair.key.name, pair.key.budgets, pair.budgets).map(
        (change) => ({ ...change, keyId: pair.live.id }),
      ),
    ),
    blocked: desired.keys.flatMap((key) =>
      key.cutoverBlocker === undefined
        ? []
        : [
            {
              name: key.name,
              reason: key.cutoverBlocker,
              id: liveByName.get(key.name)?.id ?? null,
            },
          ],
    ),
    disabled: pairs
      .filter((pair) => !pair.live.enabled)
      .map((pair) => ({ id: pair.live.id, name: pair.key.name })),
    legacyKeys: live.keys.flatMap((key) => {
      const reason = legacy.get(key.name);
      return reason === undefined ? [] : [{ ...unmanagedKey(key), reason }];
    }),
    undeclaredKeys: live.keys
      .filter((key) => !declaredNames.has(key.name) && !legacy.has(key.name))
      .map((key) => unmanagedKey(key)),
    undeclaredKeyBudgets: open.flatMap((pair) =>
      undeclaredBudgets(pair.key.name, pair.key.budgets, pair.budgets),
    ),
    ...planSharedBudgets(desired, live),
  };
}

/** Whether `reconcile` has anything to write. Undeclared, disabled and blocked items do not count. */
export function hasPendingChanges(plan: VirtualKeysPlan): boolean {
  return (
    plan.create.length +
      plan.update.length +
      plan.keyBudgets.length +
      plan.sharedBudgets.length >
    0
  );
}
