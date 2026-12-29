import type {
  BudgetChange,
  LegacyKey,
  SettingChange,
  VirtualKeysPlan,
} from "./plan.ts";
import type { PruneTarget } from "./virtual-keys.ts";

function setting(value: SettingChange["live"]): string {
  if (value === null) return "none";
  if (typeof value !== "object") return String(value);
  return value.length === 0 ? "all" : value.join(",");
}

function limits(value: BudgetChange["live"]): string {
  if (value === null) return "none";
  const soft = value.softUsd === null ? "none" : `$${String(value.softUsd)}`;
  if (value.enforcement?.warning_only === true) return `${soft} warning only`;
  const cycle = value.enforcement?.billing_cycle_day;
  const amounts = `${soft}/$${String(value.hardUsd)}`;
  return cycle == null
    ? amounts
    : `${amounts} (billing cycle day ${String(cycle)}, account ${value.enforcement?.billing_account_id ?? "unspecified"})`;
}

function budgetLine(change: BudgetChange): string {
  return `  ${change.target} ${change.period}: ${limits(change.live)} -> ${limits(change.declared)}`;
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0
    ? []
    : [`${title} (${String(lines.length)})`, ...lines, ""];
}

export function legacyLine(key: LegacyKey): string {
  return `  ${key.name} (${key.id}), ${key.enabled ? "ENABLED" : "disabled"}: ${key.reason}`;
}

export function formatVirtualKeysPlan(
  plan: VirtualKeysPlan,
  undeclared: readonly PruneTarget[],
): string {
  const lines = [
    ...section(
      "Keys to create",
      plan.create.map(
        (key) =>
          `  ${key.name}: ${String(key.rpmLimit)} RPM, ${String(key.tpmLimit)} TPM, daily ${limits(key.budgets.daily ?? null)}, monthly ${limits(key.budgets.monthly ?? null)}, secret to 1Password ${key.onePassword.item}/${key.onePassword.field}`,
      ),
    ),
    ...section(
      "Keys to update",
      plan.update.map(
        (entry) =>
          `  ${entry.name}: ${entry.changes
            .map(
              (change) =>
                `${change.field} ${setting(change.live)} -> ${setting(change.declared)}`,
            )
            .join("; ")}`,
      ),
    ),
    ...section(
      "Key budgets to set (soft/hard)",
      plan.keyBudgets.map((change) => budgetLine(change)),
    ),
    ...section(
      "Shared budgets to set (soft/hard)",
      plan.sharedBudgets.map((change) => budgetLine(change)),
    ),
    ...section(
      "Declared but disabled, left as they are",
      plan.disabled.map((key) => `  ${key.name} (${key.id})`),
    ),
    ...section(
      "Known legacy keys, never pruned",
      plan.legacyKeys.map((key) => legacyLine(key)),
    ),
    ...section(
      "Live but not declared, left as they are",
      undeclared.map((target) => `  ${target.label}`),
    ),
    ...section(
      "Blocked, neither created nor changed",
      plan.blocked.map((key) => `  ${key.name}: ${key.reason}`),
    ),
  ];
  return lines.join("\n").trimEnd();
}
