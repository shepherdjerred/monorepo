import { z } from "zod";
import {
  LiveKeyBudgetSchema,
  LiveSharedBudgetSchema,
  LiveVirtualKeySchema,
  type LiveVirtualKeysState,
} from "./live.ts";
import { declaredSettings, type VirtualKeysPlan } from "./plan.ts";
import type {
  BudgetLimits,
  VirtualKeyDeclaration,
  VirtualKeysDesiredState,
} from "./schema.ts";
import { GatewayRejection, type GatewayAdmin } from "./gateway-admin.ts";

export type SecretItem = {
  readonly title: string;
  readonly field: string;
  readonly secret: string;
  readonly note: string;
};

/** Where a new key's secret goes. The caller owns it: this package reads no secret store. */
export type SecretVault = {
  /** Titles and IDs of every item in the vault. */
  readonly itemNames: () => Promise<ReadonlySet<string>>;
  /** Creates the item, then reads the field back. Returns the item's ID. */
  readonly createItem: (item: SecretItem) => Promise<string>;
};

export type OpenVault = (use: {
  readonly creates: boolean;
}) => Promise<SecretVault>;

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

const AuditEntrySchema = z.object({
  actor: z.string(),
  action: z.string(),
  resource_id: z.string(),
  diff: z.object({ after: z.object({ name: z.string().nullish() }).nullish() }),
});

/**
 * The key that this run's create made although its answer was lost. The audit log
 * names the run in the same transaction as the key. A key with the right name
 * proves nothing, because another run may have made it.
 */
async function findCreatedKey(
  admin: GatewayAdmin,
  name: string,
): Promise<string | null> {
  const entries = await readList(
    admin,
    "/audit-log?resource_type=virtual_key&limit=1000",
    AuditEntrySchema,
  );
  return (
    entries.find(
      (entry) =>
        entry.actor === admin.actor &&
        entry.action === "create" &&
        entry.diff.after?.name === name,
    )?.resource_id ?? null
  );
}

/** Says what a create with an unknown outcome left, when nothing proves that this run made it. */
async function describeUnproven(
  admin: GatewayAdmin,
  name: string,
): Promise<string> {
  const keys = await readList(admin, "/keys", LiveVirtualKeySchema);
  const found = keys.find((key) => key.name === name);
  return found === undefined
    ? `No key named ${name} exists now, but the gateway may still finish the request. Run plan before you try again.`
    : `Nothing was disabled. A key named ${name} (${found.id}) exists, but nothing shows that this run made it. Check whether its secret is in 1Password. If nobody has the secret, delete the key.`;
}

/** Disables what a failed create left behind, and says in one sentence what that was. */
async function disableLeftover(
  admin: GatewayAdmin,
  key: VirtualKeyDeclaration,
  knownId: string | null,
): Promise<string> {
  let id = knownId;
  try {
    id ??= await findCreatedKey(admin, key.name);
    if (id === null) return await describeUnproven(admin, key.name);
    await admin.send({
      method: "POST",
      path: `/keys/${id}/toggle`,
      body: { enabled: false },
    });
    return `The key (${id}) is disabled, so it cannot be used. Before you run reconcile again, delete that key, and delete the 1Password item "${key.onePassword.item}" if it exists.`;
  } catch (error) {
    return `IT MAY STILL BE LIVE: key ${id ?? key.name} could not be checked or disabled (${message(error)}). Check it in Hub at /llm/policies now.`;
  }
}

/** A 4xx answer to the create itself: the gateway made nothing. */
function wasRefused(error: unknown, id: string | null): boolean {
  return (
    id === null &&
    error instanceof GatewayRejection &&
    error.status >= 400 &&
    error.status < 500
  );
}

/**
 * Creates one key: the key, then its budgets, then its secret in 1Password. The
 * secret stays in this function. If a step fails, the key that this run made is
 * disabled.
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
      const limits = key.budgets[period];
      if (limits !== undefined) await setKeyBudget(admin, id, period, limits);
    }
    return await vault.createItem({
      title: key.onePassword.item,
      field: key.onePassword.field,
      secret: created.data.plaintext_key,
      note: `llm-gateway virtual key "${key.name}" (${id}). Declared in packages/llm-policy and created by \`toolkit llm keys reconcile\`.`,
    });
  } catch (error) {
    const leftover = wasRefused(error, id)
      ? "The gateway refused to create it, so this run made no key and disabled none."
      : await disableLeftover(admin, key, id);
    throw new Error(
      `Virtual key "${key.name}" was not set up: ${message(error)}\n${leftover}`,
      { cause: error },
    );
  }
}

/**
 * Declared keys that work but whose secret is nowhere. A run that was killed
 * between the create and the 1Password write leaves one, and it matches the plan.
 */
function keysWithoutItem(
  desired: VirtualKeysDesiredState,
  plan: VirtualKeysPlan,
  items: ReadonlySet<string>,
): VirtualKeyDeclaration[] {
  const skipped = new Set(
    [...plan.create, ...plan.disabled, ...plan.blocked].map((key) => key.name),
  );
  return desired.keys.filter(
    (key) => !skipped.has(key.name) && !items.has(key.onePassword.item),
  );
}

/** Makes every declared change, one after another. The first failure stops it. */
export async function applyVirtualKeysPlan(
  desired: VirtualKeysDesiredState,
  plan: VirtualKeysPlan,
  deps: {
    readonly admin: GatewayAdmin;
    readonly openVault: OpenVault;
    readonly report: (line: string) => void;
  },
): Promise<void> {
  const { admin, report } = deps;
  const vault = await deps.openVault({ creates: plan.create.length > 0 });
  const items = await vault.itemNames();
  for (const key of keysWithoutItem(desired, plan, items)) {
    report(
      `NO SECRET: key ${key.name} is live, but its 1Password item ${key.onePassword.item} does not exist. If nobody has the secret, delete the key and run reconcile again.`,
    );
  }
  const taken = plan.create.filter((key) => items.has(key.onePassword.item));
  if (taken.length > 0) {
    throw new Error(
      `Nothing was changed. These keys do not exist, but their 1Password items do, and reconcile never overwrites an item: ${taken
        .map((key) => `${key.name} (${key.onePassword.item})`)
        .join(", ")}`,
    );
  }
  for (const change of plan.sharedBudgets) {
    await admin.send({
      method: "PUT",
      path: "/shared-budgets",
      body: {
        provider: change.target === "all" ? null : change.target,
        ...budgetBody(change.period, change.declared),
        ...(change.declared.enforcement === undefined
          ? {}
          : { enforcement: change.declared.enforcement }),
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
