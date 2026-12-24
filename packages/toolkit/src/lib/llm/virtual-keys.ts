import {
  LiveKeyBudgetSchema,
  LiveSharedBudgetSchema,
  LiveVirtualKeySchema,
  type LiveVirtualKeysState,
} from "@shepherdjerred/llm-policy/live";
import {
  declaredSettings,
  type VirtualKeysPlan,
} from "@shepherdjerred/llm-policy/plan";
import type {
  BudgetLimits,
  VirtualKeyDeclaration,
} from "@shepherdjerred/llm-policy/schema";
import { z } from "zod";
import type { SecretVault } from "./credential-writes.ts";
import type { GatewayAdmin } from "./gateway-admin.ts";

const CreatedKeySchema = z.object({
  key: z.object({ id: z.string().min(1) }),
  plaintext_key: z.string().min(1),
});

async function readList<Schema extends z.ZodType>(
  admin: GatewayAdmin,
  path: string,
  schema: Schema,
): Promise<z.output<Schema>[]> {
  const response = await admin.send({ method: "GET", path });
  return z.array(schema).parse(await response.json());
}

export async function readLiveVirtualKeys(
  admin: GatewayAdmin,
): Promise<LiveVirtualKeysState> {
  const [keys, budgets, sharedBudgets] = await Promise.all([
    readList(admin, "/keys", LiveVirtualKeySchema),
    readList(admin, "/budgets", LiveKeyBudgetSchema),
    readList(admin, "/shared-budgets", LiveSharedBudgetSchema),
  ]);
  return { keys, budgets, sharedBudgets };
}

function budgetBody(period: string, limits: BudgetLimits) {
  return {
    period,
    soft_limit_usd: limits.softUsd,
    hard_limit_usd: limits.hardUsd,
  };
}

function setKeyBudget(
  admin: GatewayAdmin,
  keyId: string,
  period: string,
  limits: BudgetLimits,
): Promise<Response> {
  return admin.send({
    method: "PUT",
    path: "/budgets",
    body: { virtual_key_id: keyId, ...budgetBody(period, limits) },
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A failed create may still have made the key, for example when the answer was lost. */
async function findKeyId(
  admin: GatewayAdmin,
  name: string,
): Promise<string | null> {
  const keys = await readList(admin, "/keys", LiveVirtualKeySchema);
  return (
    keys.find((key) => key.name === name && key.revoked_at == null)?.id ?? null
  );
}

/** Disables what a failed create left behind, and says in one sentence what that was. */
async function disableLeftover(
  admin: GatewayAdmin,
  key: VirtualKeyDeclaration,
  knownId: string | null,
): Promise<string> {
  let id = knownId;
  try {
    id ??= await findKeyId(admin, key.name);
    if (id === null) return "No key was created.";
    await admin.send({
      method: "POST",
      path: `/keys/${id}/toggle`,
      body: { enabled: false },
    });
    return `The key (${id}) is disabled, so it cannot be used. Before you run reconcile again, delete that key, and delete the 1Password item "${key.onePassword.item}" if it exists.`;
  } catch (error) {
    return `IT MAY STILL BE LIVE: key ${id ?? key.name} could not be disabled (${message(error)}). Disable it in Hub at /llm/policies now.`;
  }
}

/**
 * Creates one key: the key, then its budgets, then its secret in 1Password. The
 * secret stays in this function. If any step fails, the key is disabled.
 */
async function createKey(
  admin: GatewayAdmin,
  vault: SecretVault,
  key: VirtualKeyDeclaration,
): Promise<string> {
  let id: string | null = null;
  try {
    const response = await admin.send({
      method: "POST",
      path: "/keys",
      body: { name: key.name, ...declaredSettings(key) },
    });
    // A parse error could quote the body, which holds the secret.
    const created = CreatedKeySchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!created.success) {
      throw new Error("the gateway's answer to the create was not readable");
    }
    id = created.data.key.id;
    for (const period of ["daily", "monthly"] as const) {
      await setKeyBudget(admin, id, period, key.budgets[period]);
    }
    return await vault.createItem({
      title: key.onePassword.item,
      field: key.onePassword.field,
      secret: created.data.plaintext_key,
      note: `llm-gateway virtual key "${key.name}" (${id}). Declared in packages/llm-policy and created by \`toolkit llm keys reconcile\`.`,
    });
  } catch (error) {
    const leftover = await disableLeftover(admin, key, id);
    throw new Error(
      `Virtual key "${key.name}" was not set up: ${message(error)}\n${leftover}`,
      { cause: error },
    );
  }
}

/** Makes every declared change, one after another. The first failure stops it. */
export async function applyVirtualKeysPlan(
  plan: VirtualKeysPlan,
  deps: {
    readonly admin: GatewayAdmin;
    readonly openVault: () => Promise<SecretVault>;
    readonly report: (line: string) => void;
  },
): Promise<void> {
  const { admin, report } = deps;
  const vault = plan.create.length > 0 ? await deps.openVault() : null;
  if (vault !== null) {
    const existing = await vault.itemNames();
    const taken = plan.create.filter((key) =>
      existing.has(key.onePassword.item),
    );
    if (taken.length > 0) {
      throw new Error(
        `Nothing was changed. These keys do not exist, but their 1Password items do, and reconcile never overwrites an item: ${taken
          .map((key) => `${key.name} (${key.onePassword.item})`)
          .join(", ")}`,
      );
    }
  }
  for (const change of plan.sharedBudgets) {
    await admin.send({
      method: "PUT",
      path: "/shared-budgets",
      body: {
        provider: change.target === "all" ? null : change.target,
        ...budgetBody(change.period, change.declared),
      },
    });
    report(`set the ${change.period} shared budget for ${change.target}`);
  }
  for (const entry of plan.update) {
    await admin.send({
      method: "PATCH",
      path: `/keys/${entry.id}`,
      body: Object.fromEntries(
        entry.changes.map((change) => [change.field, change.declared]),
      ),
    });
    report(`updated ${entry.name}`);
  }
  for (const change of plan.keyBudgets) {
    await setKeyBudget(admin, change.keyId, change.period, change.declared);
    report(`set the ${change.period} budget of ${change.target}`);
  }
  if (vault === null) return;
  for (const key of plan.create) {
    const itemId = await createKey(admin, vault, key);
    report(
      `created ${key.name}; its secret is in 1Password item ${key.onePassword.item} (${itemId})`,
    );
  }
}

export type PruneTarget = { readonly path: string; readonly label: string };

export function pruneTargets(plan: VirtualKeysPlan): PruneTarget[] {
  return [
    ...plan.undeclaredKeys.map((key) => ({
      path: `/keys/${key.id}`,
      label: `key ${key.name} (${key.id}), ${key.enabled ? "ENABLED" : "disabled"}, last used ${key.lastUsedAt ?? "never"}`,
    })),
    ...plan.undeclaredKeyBudgets.map((budget) => ({
      path: `/budgets/${budget.id}`,
      label: `${budget.period} budget of key ${budget.target} (${budget.id})`,
    })),
    ...plan.undeclaredSharedBudgets.map((budget) => ({
      path: `/shared-budgets/${budget.id}`,
      label: `${budget.period} shared budget for ${budget.target} (${budget.id})`,
    })),
  ];
}

/** Changes whenever the list does, so a confirmation covers only what was shown. */
export function pruneCode(targets: readonly PruneTarget[]): string {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(targets.map((target) => target.path).toSorted()))
    .digest("hex")
    .slice(0, 12);
}

export async function prune(
  admin: GatewayAdmin,
  targets: readonly PruneTarget[],
  report: (line: string) => void,
): Promise<void> {
  for (const target of targets) {
    await admin.send({ method: "DELETE", path: target.path });
    report(`deleted ${target.label}`);
  }
}
