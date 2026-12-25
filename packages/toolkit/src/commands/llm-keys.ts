import { parseArgs } from "node:util";
import { VIRTUAL_KEYS_DESIRED_STATE } from "@shepherdjerred/llm-policy";
import type { LiveVirtualKeysState } from "@shepherdjerred/llm-policy/live";
import {
  hasPendingChanges,
  planVirtualKeys,
  type VirtualKeysPlan,
} from "@shepherdjerred/llm-policy/plan";
import type { VirtualKeysDesiredState } from "@shepherdjerred/llm-policy/schema";
import { openSecretVault } from "#lib/llm/credential-writes.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";
import { trustedGatewayOrigin } from "#lib/llm/gateway-origin.ts";
import {
  openGatewayAdmin,
  type GatewayAdmin,
  type GatewayFetch,
} from "@shepherdjerred/llm-policy/gateway-admin";
import {
  gatewayProxyStatus,
  resolveGatewayProxyPaths,
  type GatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";
import {
  formatVirtualKeysPlan,
  legacyLine,
} from "@shepherdjerred/llm-policy/virtual-keys-format";
import {
  applyVirtualKeysPlan,
  prune,
  pruneCode,
  pruneTargets,
  readLiveVirtualKeys,
  type OpenVault,
} from "@shepherdjerred/llm-policy/virtual-keys";

const KEYS_HELP = `
toolkit llm keys — compare the declared gateway virtual keys with the live ones

Usage:
  toolkit llm keys [plan] [--only <name>]... [--json]
  toolkit llm keys reconcile [--only <name>]...
  toolkit llm keys reconcile --prune [--confirm <code>]

plan only reads. reconcile creates and updates the declared keys and budgets.
Keys and budgets that are not declared are listed and left alone, and so are
declared keys that are blocked until a decision is made.

  --only <name>     Limit the command to one declared key. Shared budgets and
                    undeclared keys are then ignored.
  --prune           Delete what is not declared, and nothing else. Keys that
                    the declaration lists as legacy are kept. Without
                    --confirm it only prints the exact list and a code.
  --confirm <code>  Delete that list. The code is refused if the list changed.

The declaration is packages/llm-policy/src/virtual-keys-desired-state.json. A new
key's secret goes straight to its 1Password item and is never printed. reconcile
also names each live declared key that has no 1Password item.
`.trim();

export type KeysCommandDeps = {
  readonly paths?: GatewayProxyPaths | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly fetchImpl?: GatewayFetch | undefined;
  readonly stdout?: ((line: string) => void) | undefined;
  readonly adminToken?: string | undefined;
  readonly desired?: VirtualKeysDesiredState | undefined;
  readonly openVault?: OpenVault | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
};

async function adminToken(): Promise<string> {
  const values = await resolveCredentialValues(["LLM_GATEWAY_ADMIN_TOKEN"]);
  const token = values["LLM_GATEWAY_ADMIN_TOKEN"];
  if (token === undefined || token.length === 0) {
    throw new Error("LLM gateway admin token is empty.");
  }
  return token;
}

async function connect(deps: KeysCommandDeps): Promise<GatewayAdmin> {
  const status = await gatewayProxyStatus({
    paths:
      deps.paths ??
      resolveGatewayProxyPaths({ platform: deps.platform, env: deps.env }),
    env: deps.env,
  });
  const given = deps.adminToken;
  return openGatewayAdmin({
    adminUrl: status.adminUrl,
    trustedOrigin: trustedGatewayOrigin,
    token: given === undefined ? adminToken : () => Promise.resolve(given),
    fetchImpl: deps.fetchImpl,
    sleep: deps.sleep,
  });
}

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
  if (values.prune && values.only.length > 0) {
    throw new Error("--prune and --only cannot be combined.");
  }
  return { action, ...values };
}

/** Shows the exact list first. Deletes only with the code printed for that list. */
async function pruneUndeclared(
  admin: GatewayAdmin,
  plan: VirtualKeysPlan,
  confirmation: string | undefined,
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
  const code = pruneCode(targets);
  report(
    `Not declared (${String(targets.length)}):\n${targets.map((target) => `  ${target.label}`).join("\n")}`,
  );
  if (confirmation === undefined) {
    report(
      `Nothing was deleted. Deleting is final. To delete exactly these: toolkit llm keys reconcile --prune --confirm ${code}`,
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

const NOTHING_UNDECLARED = {
  undeclaredKeys: [],
  undeclaredKeyBudgets: [],
  undeclaredSharedBudgets: [],
};

export async function handleKeys(
  args: readonly string[],
  deps: KeysCommandDeps,
): Promise<void> {
  const report =
    deps.stdout ??
    ((line: string) => {
      console.log(line);
    });
  const options = parseKeysArgs(args);
  if (options.help) {
    report(KEYS_HELP);
    return;
  }
  const declared = deps.desired ?? VIRTUAL_KEYS_DESIRED_STATE;
  const limited = options.only.length > 0;
  const desired = limited ? limitTo(declared, options.only) : declared;
  if (limited && options.action === "reconcile") refuseBlocked(desired);
  const admin = await connect(deps);
  const full = planVirtualKeys(desired, await readLive(admin));
  const plan = limited ? { ...full, ...NOTHING_UNDECLARED } : full;

  if (options.prune) {
    await pruneUndeclared(admin, plan, options.confirm, report);
    return;
  }
  if (options.json) {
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
  if (options.action === "plan") return;
  await applyVirtualKeysPlan(desired, plan, {
    admin,
    openVault: deps.openVault ?? openSecretVault,
    report,
  });
}
