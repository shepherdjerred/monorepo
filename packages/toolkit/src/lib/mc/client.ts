import path from "node:path";
import type { z } from "zod";
import {
  ErrorResponseSchema,
  type StatusResponse,
} from "@shepherdjerred/mc-harness/protocol/ipc.ts";
import {
  DEFAULT_DAEMON_TTL_SECONDS,
  SOCKET_PATH,
} from "@shepherdjerred/mc-harness/protocol/paths.ts";
import { needsBridgeToken } from "@shepherdjerred/mc-harness/protocol/live.ts";
import {
  assertRuntimeServes,
  type McRuntime,
  resolveMcRuntime,
} from "#lib/mc/runtime.ts";
import {
  assertProtocol,
  cleanDeadMcDaemonFiles,
  ensureMcDaemon,
  probeMcDaemonStatus,
} from "#lib/mc/spawn.ts";

export const START_HINT =
  "The mc daemon is not running. Start it with: toolkit mc daemon start";

export type DaemonMethod = "GET" | "POST" | "DELETE";

/**
 * The shared socket may belong to a daemon started from another worktree.
 * That daemon can own a live sandbox, so a mismatch is refused and the other
 * process is left running. Both paths are absolute.
 */
export function daemonCheckoutMismatch(
  daemonRoot: string,
  checkout: string,
): string | null {
  const daemon = path.resolve(daemonRoot);
  const here = path.resolve(checkout);
  return daemon === here
    ? null
    : `The mc daemon at ${SOCKET_PATH} is serving ${daemon}, but this checkout is ${here}. Stop that daemon from its own checkout; this command will not stop a daemon that may own a live sandbox.`;
}

function assertStatusMatchesRuntime(
  status: StatusResponse,
  runtime: McRuntime,
): void {
  assertProtocol(status);
  const mismatch = daemonCheckoutMismatch(status.repoRoot, runtime.root);
  if (mismatch !== null) {
    throw new Error(mismatch);
  }
}

let resolveLiveToken: () => Promise<Readonly<Record<string, string>>> = () =>
  Promise.resolve({});

export function setLiveTokenResolver(
  resolver: () => Promise<Readonly<Record<string, string>>>,
): void {
  resolveLiveToken = resolver;
}

async function ensureReadyCheckoutDaemon(resourcePath: string): Promise<void> {
  const runtime = await resolveMcRuntime();
  assertRuntimeServes(runtime, resourcePath);
  const existing = await probeMcDaemonStatus();
  if (existing !== null) {
    assertStatusMatchesRuntime(existing, runtime);
    return;
  }

  if (Bun.env["TOOLKIT_MC_NO_AUTOSTART"] === "1") {
    await cleanDeadMcDaemonFiles();
    throw new Error(START_HINT);
  }

  const { status, started } = await ensureMcDaemon(
    DEFAULT_DAEMON_TTL_SECONDS,
    needsBridgeToken(resourcePath) ? await resolveLiveToken() : {},
  );
  if (started) {
    console.error(
      `Started the mc daemon (pid ${String(status.pid)}); stop it with 'toolkit mc daemon stop'.`,
    );
  }
  assertStatusMatchesRuntime(status, runtime);
}

/** One request to the mc-harness daemon over its unix socket. */
export function daemonRequest<Schema extends z.ZodType>(
  schema: Schema,
  method: DaemonMethod,
  resourcePath: string,
  body?: unknown,
): Promise<z.infer<Schema>> {
  return daemonSend(schema, method, resourcePath, { body });
}

/**
 * `daemonRequest` with headers: live write flags (reason, confirmations) for
 * `/targets/live/...` writes.
 */
export async function daemonSend<Schema extends z.ZodType>(
  schema: Schema,
  method: DaemonMethod,
  resourcePath: string,
  init: { body?: unknown; headers?: Record<string, string> },
): Promise<z.infer<Schema>> {
  const { body, headers = {} } = init;
  await ensureReadyCheckoutDaemon(resourcePath);

  let response: Response;
  try {
    response = await fetch(`http://daemon${resourcePath}`, {
      unix: SOCKET_PATH,
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not reach the mc daemon (${message}). The daemon may have exited during the request — retry the command.`,
      { cause: error },
    );
  }
  const json: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorResponseSchema.safeParse(json);
    throw new Error(
      parsed.success
        ? `mc daemon: ${parsed.data.error}`
        : `mc daemon error (HTTP ${String(response.status)})`,
    );
  }
  return schema.parse(json);
}
