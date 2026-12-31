import { realpath } from "node:fs/promises";
import path from "node:path";
import { isLiveRoute } from "@shepherdjerred/mc-harness/protocol/live.ts";
import { RUNTIME_ROOT_ENV } from "@shepherdjerred/mc-harness/protocol/paths.ts";
import { repoRoot } from "#lib/deployed/git.ts";

/** Where the mc daemon runs from: the checkout, or a deployed live-only bundle. */
export type McRuntime = { root: string; liveOnly: boolean };

/**
 * `TOOLKIT_MC_RUNTIME_ROOT` wins and disables checkout discovery, so on a host
 * that sets it no directory a caller controls can supply the daemon's code.
 */
export async function resolveMcRuntime(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  findCheckout: () => Promise<string | null> = repoRoot,
): Promise<McRuntime> {
  const deployed = env[RUNTIME_ROOT_ENV];
  if (deployed !== undefined && deployed !== "") {
    if (!path.isAbsolute(deployed)) {
      throw new Error(`${RUNTIME_ROOT_ENV} must be an absolute path.`);
    }
    // The daemon reports its real path, which must equal this root.
    const root = await realpath(deployed).catch((error: unknown) => {
      throw new Error(`No mc daemon runtime is deployed at ${deployed}.`, {
        cause: error,
      });
    });
    return { root, liveOnly: true };
  }
  const checkout = await findCheckout();
  if (checkout === null) {
    throw new Error(
      `toolkit mc must run inside the monorepo checkout. For --target live without one, set ${RUNTIME_ROOT_ENV} to a deployed mc daemon runtime.`,
    );
  }
  return { root: checkout, liveOnly: false };
}

/** The checkout, for work a live-only runtime cannot do. */
export async function requireMcCheckout(what: string): Promise<string> {
  const { root, liveOnly } = await resolveMcRuntime();
  if (liveOnly) {
    throw new Error(
      `${what} needs the monorepo checkout; this host has only the live runtime (${RUNTIME_ROOT_ENV}).`,
    );
  }
  return root;
}

/** Refuses a daemon route that needs the checkout before starting anything. */
export function assertRuntimeServes(
  runtime: McRuntime,
  resourcePath: string,
): void {
  if (runtime.liveOnly && !isLiveRoute(resourcePath)) {
    throw new Error(
      `Sandboxes, clients and playtests need the monorepo checkout; this host has only the live runtime (${RUNTIME_ROOT_ENV}). Pass --target live for live tsmc.`,
    );
  }
}
