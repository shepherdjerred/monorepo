import { parseArgs } from "node:util";
import { VIRTUAL_KEYS_DESIRED_STATE } from "./index.ts";
import type { LiveVirtualKeysState } from "./live.ts";
import {
  hasPendingChanges,
  planVirtualKeys,
  type VirtualKeysPlan,
} from "./plan.ts";
import type { VirtualKeysDesiredState } from "./schema.ts";
import {
  openGatewayAdmin,
  type GatewayAdmin,
  type GatewayFetch,
} from "./gateway-admin.ts";
import { formatVirtualKeysPlan, legacyLine } from "./virtual-keys-format.ts";
import {
  applyVirtualKeysPlan,
  prune,
  pruneCode,
  pruneTargets,
  readLiveVirtualKeys,
  type OpenVault,
} from "./virtual-keys.ts";

const KEYS_HELP = `
toolkit llm keys — compare the declared gateway virtual keys with the live ones

Usage:
  toolkit llm keys [plan] [--only <name>]... [--json]
  toolkit llm keys reconcile [--only <name>]...
  toolkit llm keys reconcile --prune [--only <name>]... [--confirm <code>]

plan only reads. reconcile creates and updates the declared keys and budgets.
Keys and budgets that are not declared are listed and left alone, and so are
declared keys that are blocked until a decision is made.

  --only <name>     Limit the command to one declared key. Shared budgets and
                    undeclared keys are then ignored. With --prune, limit it
                    to one undeclared key and leave the others alone.
  --prune           Delete what is not declared, and nothing else. Keys that
                    the declaration lists as legacy are kept. Without
                    --confirm it only prints the exact list and a code.
  --confirm <code>  Delete that list. The code is refused if the list changed.

The declaration is packages/llm-policy/src/virtual-keys-desired-state.json. A new
key's secret goes straight to its 1Password item and is never printed. reconcile
also names each live declared key that has no 1Password item.
`.trim();

export type RunKeysCommandOptions = {
  readonly resolveAdminUrl: () => Promise<string>;
  readonly trustedOrigin: (adminUrl: string) => string;
  readonly resolveAdminToken: () => Promise<string>;
  readonly openVault: OpenVault;
  readonly fetchImpl?: GatewayFetch | undefined;
  readonly stdout: (line: string) => void;
  readonly desired?: VirtualKeysDesiredState | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
};

/** A list that could not be read is an error, never an empty list. */
async function readLive(admin: GatewayAdmin): Promise<LiveVirtualKeysState> {
  try {
    return await readLiveVirtualKeys(admin);
  } catch (error) {
    throw new Error(
      `Nothing was changed: the live keys and budgets could not be read. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

const NOTHING_UNDECLARED = {
  undeclaredKeys: [],
  undeclaredKeyBudgets: [],
  undeclaredSharedBudgets: [],
};

function limitTo(
  desired: VirtualKeysDesiredState,
  names: readonly string[],
): VirtualKeysDesiredState {
  const unknown = names.filter(
    (name) => !desired.keys.some((key) => key.name === name),
  );
  if (unknown.length > 0) {
    throw new Error(`Not a declared key: ${unknown.join(", ")}`);
  }
  return {
    sharedBudgets: [],
    legacyKeys: [],
    keys: desired.keys.filter((key) => names.includes(key.name)),
  };
}

/** Pruning only some keys. A declared or legacy key is never a prune target. */
function refuseKept(
  declared: VirtualKeysDesiredState,
  names: readonly string[],
): void {
  const kept = [...declared.keys, ...declared.legacyKeys]
    .map((key) => key.name)
    .filter((name) => names.includes(name));
  if (kept.length > 0) {
    throw new Error(
      `Nothing was deleted: the declaration keeps ${kept.join(", ")}.`,
    );
  }
}

/** No names means every undeclared key and budget. */
function limitPruneTo(
  plan: VirtualKeysPlan,
  names: readonly string[],
): VirtualKeysPlan {
  if (names.length === 0) return plan;
  const undeclaredKeys = plan.undeclaredKeys.filter((key) =>
    names.includes(key.name),
  );
  const missing = names.filter(
    (name) => !undeclaredKeys.some((key) => key.name === name),
  );
  if (missing.length > 0) {
    throw new Error(
      `Nothing was deleted: the gateway has no undeclared key ${missing.join(", ")}.`,
    );
  }
  return { ...plan, ...NOTHING_UNDECLARED, undeclaredKeys };
}

/** A full run skips blocked keys. Naming one is a request that must be refused. */
function refuseBlocked(desired: VirtualKeysDesiredState): void {
  const blocked = desired.keys.flatMap((key) =>
    key.cutoverBlocker === undefined
      ? []
      : [`${key.name} is blocked. ${key.cutoverBlocker}`],
  );
  if (blocked.length > 0) {
    throw new Error(`Nothing was changed. ${blocked.join("\n")}`);
  }
}

function parseKeysArgs(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      only: { type: "string", multiple: true, default: [] },
      prune: { type: "boolean", default: false },
      confirm: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const action = positionals[0] ?? "plan";
  if ((action !== "plan" && action !== "reconcile") || positionals.length > 1) {
    throw new Error(
      `Unknown llm keys action "${positionals.join(" ")}". Expected plan or reconcile.`,
    );
  }
  if (action === "plan" && (values.prune || values.confirm !== undefined)) {
    throw new Error("--prune and --confirm belong to reconcile.");
  }
  if (action === "reconcile" && values.json) {
    throw new Error("--json belongs to plan.");
  }
  if (values.confirm !== undefined && !values.prune) {
    throw new Error("--confirm needs --prune.");
  }
  return { action, ...values };
}

/** Shows the exact list first. Deletes only with the code printed for that list. */
async function pruneUndeclared(
  admin: GatewayAdmin,
  plan: VirtualKeysPlan,
  parsed: { readonly confirm?: string | undefined; readonly only: string[] },
  report: (line: string) => void,
): Promise<void> {
  if (plan.legacyKeys.length > 0) {
    report(
      `Known legacy keys, never pruned (${String(plan.legacyKeys.length)}):\n${plan.legacyKeys.map((key) => legacyLine(key)).join("\n")}`,
    );
  }
  const targets = pruneTargets(plan);
  if (targets.length === 0) {
    report("Nothing to prune.");
    return;
  }
  const confirmation = parsed.confirm;
  const only = parsed.only.map((name) => `--only ${name} `).join("");
  const code = pruneCode(targets);
  report(
    `Not declared (${String(targets.length)}):\n${targets.map((target) => `  ${target.label}`).join("\n")}`,
  );
  if (confirmation === undefined) {
    report(
      `Nothing was deleted. Deleting is final. To delete exactly these: toolkit llm keys reconcile --prune ${only}--confirm ${code}`,
    );
    return;
  }
  if (confirmation !== code) {
    throw new Error(
      `Nothing was deleted: ${confirmation} is not the code for this list, so the list has changed. Read it again; its code is ${code}.`,
    );
  }
  await prune(admin, targets, report);
}

export async function runKeysCommand(
  args: readonly string[],
  options: RunKeysCommandOptions,
): Promise<void> {
  const report = options.stdout;
  const parsed = parseKeysArgs(args);
  if (parsed.help) {
    report(KEYS_HELP);
    return;
  }
  const declared = options.desired ?? VIRTUAL_KEYS_DESIRED_STATE;
  const limited = parsed.only.length > 0 && !parsed.prune;
  if (parsed.prune) refuseKept(declared, parsed.only);
  const desired = limited ? limitTo(declared, parsed.only) : declared;
  if (limited && parsed.action === "reconcile") refuseBlocked(desired);
  const admin = await openGatewayAdmin({
    adminUrl: await options.resolveAdminUrl(),
    trustedOrigin: options.trustedOrigin,
    token: options.resolveAdminToken,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
  });
  const full = planVirtualKeys(desired, await readLive(admin));
  const plan = limited ? { ...full, ...NOTHING_UNDECLARED } : full;

  if (parsed.prune) {
    await pruneUndeclared(
      admin,
      limitPruneTo(plan, parsed.only),
      parsed,
      report,
    );
    return;
  }
  if (parsed.json) {
    report(JSON.stringify(plan, null, 2));
    return;
  }
  const text = formatVirtualKeysPlan(plan, pruneTargets(plan));
  if (text !== "") report(text);
  if (!hasPendingChanges(plan)) {
    report(
      plan.blocked.length > 0
        ? "Everything that is not blocked matches the gateway."
        : "The declared keys and budgets match the gateway.",
    );
  }
  if (parsed.action === "plan") return;
  await applyVirtualKeysPlan(desired, plan, {
    admin,
    openVault: options.openVault,
    report,
  });
}
