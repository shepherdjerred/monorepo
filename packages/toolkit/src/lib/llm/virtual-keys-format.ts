import type {
  BudgetChange,
  SettingChange,
  VirtualKeysPlan,
} from "@shepherdjerred/llm-policy/plan";
import type { VirtualKeysDesiredState } from "@shepherdjerred/llm-policy/schema";
import type { PruneTarget } from "./virtual-keys.ts";

function setting(value: SettingChange["live"]): string {
  if (value === null) return "none";
  if (typeof value !== "object") return String(value);
  return value.length === 0 ? "all" : value.join(",");
}

function limits(value: BudgetChange["live"]): string {
  if (value === null) return "none";
  const soft = value.softUsd === null ? "none" : `$${String(value.softUsd)}`;
  return `${soft}/$${String(value.hardUsd)}`;
}

function budgetLine(change: BudgetChange): string {
  return `  ${change.target} ${change.period}: ${limits(change.live)} -> ${limits(change.declared)}`;
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0
    ? []
    : [`${title} (${String(lines.length)})`, ...lines, ""];
}

export function formatVirtualKeysPlan(
  desired: VirtualKeysDesiredState,
  plan: VirtualKeysPlan,
  undeclared: readonly PruneTarget[],
): string {
  const lines = [
    ...section(
      "Keys to create",
      plan.create.map(
        (key) =>
          `  ${key.name}: ${String(key.rpmLimit)} RPM, ${String(key.tpmLimit)} TPM, daily ${limits(key.budgets.daily)}, monthly ${limits(key.budgets.monthly)}, secret to 1Password ${key.onePassword.item}/${key.onePassword.field}`,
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
      "Live but not declared, left as they are",
      undeclared.map((target) => `  ${target.label}`),
    ),
    ...section(
      "Not ready for their workload",
      desired.keys.flatMap((key) =>
        key.cutoverBlocker === undefined
          ? []
          : [`  ${key.name}: ${key.cutoverBlocker}`],
      ),
    ),
  ];
  return lines.join("\n").trimEnd();
}
