import type { z } from "zod";
import {
  DEFAULT_TTL_SECONDS,
  ErrorResponseSchema,
  discordDaemonPaths,
} from "#lib/discord/ipc.ts";
import type { NamedIdentity } from "#lib/discord/identity.ts";
import {
  cleanDeadDiscordDaemonFiles,
  discordEnrollmentCommands,
  ensureDiscordDaemon,
  hasAutoStartDiscordTokens,
  probeDiscordDaemonStatus,
} from "#lib/discord/spawn.ts";

export function formatDiscordStartHint(
  platform: NodeJS.Platform = process.platform,
): string {
  const storeName =
    platform === "win32" ? "Windows DPAPI secret store" : "macOS Keychain";
  const enrollPrompt =
    platform === "win32"
      ? `If resolution fails, enroll each token in the ${storeName}:`
      : "If resolution fails, enroll each token in the Keychain (one Touch ID each):";
  return [
    "Discord daemon is not running. toolkit resolves DISCORD_BOT_TOKEN / DISCORD_USER_TOKEN itself",
    `(env, ~/.toolkit/config.toml [credentials], ${storeName}), so just start it:`,
    "",
    "  toolkit discord daemon start",
    "",
    enrollPrompt,
    ...discordEnrollmentCommands(platform).map((command) => `  ${command}`),
  ].join("\n");
}

function startHint(identity: NamedIdentity | undefined): string {
  return identity === undefined
    ? formatDiscordStartHint()
    : `The Discord daemon for "${identity}" is not running; start it with 'toolkit discord daemon start --as ${identity}'.`;
}

async function ensureReadyDiscordDaemon(
  identity: NamedIdentity | undefined,
): Promise<void> {
  const existing = await probeDiscordDaemonStatus(identity);
  if (existing !== null) {
    return;
  }

  if (
    Bun.env["TOOLKIT_DISCORD_NO_AUTOSTART"] === "1" ||
    (identity === undefined && !hasAutoStartDiscordTokens())
  ) {
    await cleanDeadDiscordDaemonFiles(identity);
    throw new Error(startHint(identity));
  }

  const { status, started } = await ensureDiscordDaemon({
    ttlSeconds: DEFAULT_TTL_SECONDS,
    identity,
  });
  if (started) {
    console.error(
      `Started the Discord daemon (pid ${String(status.pid)}); stop it with 'toolkit discord daemon stop${identity === undefined ? "" : ` --as ${identity}`}'.`,
    );
  }
}

const DEFAULT_DAEMON_REQUEST_TIMEOUT_MS = 60_000;
const DAEMON_RESPONSE_OVERHEAD_MS = 15_000;

export function daemonRequestTimeoutMs(
  operationTimeoutSeconds: number,
): number {
  return Math.max(
    DEFAULT_DAEMON_REQUEST_TIMEOUT_MS,
    operationTimeoutSeconds * 1000 + DAEMON_RESPONSE_OVERHEAD_MS,
  );
}

export type DaemonRequestOptions = {
  identity?: NamedIdentity | undefined;
  timeoutMs?: number | undefined;
};

export async function daemonRequest<Schema extends z.ZodType>(
  schema: Schema,
  path: string,
  body?: unknown,
  identityOrOptions?: NamedIdentity | DaemonRequestOptions,
): Promise<z.infer<Schema>> {
  const identity =
    typeof identityOrOptions === "string"
      ? identityOrOptions
      : identityOrOptions?.identity;
  const timeoutMs =
    typeof identityOrOptions === "string" ||
    identityOrOptions?.timeoutMs === undefined
      ? DEFAULT_DAEMON_REQUEST_TIMEOUT_MS
      : identityOrOptions.timeoutMs;
  await ensureReadyDiscordDaemon(identity);

  let response: Response;
  try {
    response = await fetch(`http://daemon${path}`, {
      unix: discordDaemonPaths(identity).socket,
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not reach the Discord daemon (${message}). The daemon may have exited after accepting the request, so a send or slash command may already have run. Check the target before retrying.\n\n${startHint(identity)}`,
      { cause: error },
    );
  }
  const json: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorResponseSchema.safeParse(json);
    throw new Error(
      parsed.success
        ? `Daemon error: ${parsed.data.error}`
        : `Daemon error (HTTP ${String(response.status)})`,
    );
  }
  return schema.parse(json);
}
