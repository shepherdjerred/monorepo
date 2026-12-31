import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { withDaemonStartLock } from "@shepherdjerred/unix-socket-daemon";
import { discordDaemonEnvironment } from "#lib/discord/auth.ts";
import { discordLoginErrorForExit } from "#lib/discord/login-failure.ts";
import {
  NAMED_IDENTITIES,
  missingIdentityTokenError,
  type NamedIdentity,
} from "#lib/discord/identity.ts";
import { workstationSecretEnrollment } from "#lib/credential-cache.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";
import {
  attachRunningDaemon,
  cleanDeadDaemonFiles,
  cleanupFailedDaemonStart,
  dailyDaemonLogPath,
  probeUnixDaemonStatus,
  readDaemonStateFile,
  shutdownUnixDaemon,
} from "#lib/unix-daemon-client.ts";
import {
  type DaemonState,
  DaemonStateSchema,
  DEFAULT_TTL_SECONDS,
  discordDaemonPaths,
  type StatusResponse,
  StatusResponseSchema,
} from "#lib/discord/ipc.ts";

/** Every daemon process command line contains this (`<toolkit|bun run main> discord serve`). */
export const DISCORD_DAEMON_MARKER = "discord serve";

function startLockPath(identity: NamedIdentity | undefined): string {
  return `${discordDaemonPaths(identity).socket}.lock`;
}

const STARTUP_TIMEOUT_MS = 60_000;

/** One enrollment command per default token. */
export function discordEnrollmentCommands(platform: NodeJS.Platform): string[] {
  return [
    workstationSecretEnrollment(
      "monorepo-workstation-discord-bot-token",
      "op://Personal/ytv272dyktkeipt347f2yf5kue/BOT_TOKEN",
      platform,
    ),
    workstationSecretEnrollment(
      "monorepo-workstation-discord-user-token",
      "op://Personal/sskm6skq3mwnyqnhrmqwji6dne/TOKEN",
      platform,
    ),
  ];
}

export function formatMissingDiscordTokenMessage(
  platform: NodeJS.Platform = process.platform,
): string {
  const storeName =
    platform === "win32" ? "Windows DPAPI secret store" : "macOS Keychain";
  return [
    `toolkit could not resolve DISCORD_BOT_TOKEN or DISCORD_USER_TOKEN (env, ~/.toolkit/config.toml [credentials], ${storeName}).`,
    `Enroll each token in the ${storeName}, then retry:`,
    ...discordEnrollmentCommands(platform),
  ].join("\n");
}

export function readDiscordDaemonState(
  identity?: NamedIdentity,
): Promise<DaemonState | null> {
  return readDaemonStateFile(discordDaemonPaths(identity).state, (raw) => {
    const parsed = DaemonStateSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  });
}

export function discordDaemonLogPath(identity?: NamedIdentity): string {
  return dailyDaemonLogPath(discordDaemonPaths(identity).logs);
}

export function hasAutoStartDiscordTokens(
  source: Readonly<Record<string, string | undefined>> = Bun.env,
): boolean {
  return (
    (source["DISCORD_BOT_TOKEN"] ?? "").length > 0 ||
    (source["DISCORD_USER_TOKEN"] ?? "").length > 0
  );
}

// When running from source, process.execPath is the bun binary and Bun.main is
// the entry script; in the compiled binary, process.execPath IS the toolkit
// binary and re-invoking it directly is correct.
function serveArgv(
  passwordLogin: boolean,
  userOnly: boolean,
  identity: NamedIdentity | undefined,
): string[] {
  const isCompiled = !path
    .basename(process.execPath)
    .toLowerCase()
    .startsWith("bun");
  const argv = isCompiled
    ? [process.execPath, "discord", "serve"]
    : [process.execPath, "run", Bun.main, "discord", "serve"];
  return [
    ...argv,
    ...(passwordLogin ? ["--password-login"] : []),
    ...(userOnly ? ["--user-only"] : []),
    ...(identity === undefined ? [] : ["--as", identity]),
  ];
}

function assertDaemonCredentials(
  passwordLogin: boolean,
  userOnly: boolean,
): void {
  const botToken =
    passwordLogin || userOnly ? undefined : Bun.env["DISCORD_BOT_TOKEN"];
  const userToken = passwordLogin ? undefined : Bun.env["DISCORD_USER_TOKEN"];
  if (userOnly && (userToken === undefined || userToken === "")) {
    throw new Error("User-only Discord daemon requires DISCORD_USER_TOKEN");
  }
  if (
    passwordLogin &&
    ((Bun.env["DISCORD_USER_EMAIL"] ?? "") === "" ||
      (Bun.env["DISCORD_USER_PASSWORD"] ?? "") === "")
  ) {
    throw new Error(
      "Password login requires parent-injected DISCORD_USER_EMAIL and DISCORD_USER_PASSWORD",
    );
  }
  if (
    !passwordLogin &&
    (botToken == null || botToken.length === 0) &&
    (userToken == null || userToken.length === 0)
  ) {
    throw new Error(formatMissingDiscordTokenMessage());
  }
}

/**
 * Probes `/status` directly over the daemon socket without triggering auto-start.
 * Returns `null` when the socket is absent or refuses connection.
 */
export function probeDiscordDaemonStatus(
  identity?: NamedIdentity,
): Promise<StatusResponse | null> {
  return probeUnixDaemonStatus({
    socketPath: discordDaemonPaths(identity).socket,
    label: "Discord daemon",
    parse: (raw) => {
      const status = StatusResponseSchema.parse(raw);
      if (status.identity !== identity) {
        throw new Error(
          `Discord daemon answered as "${status.identity ?? "default"}" on the "${identity ?? "default"}" socket; stop pid ${String(status.pid)} and retry`,
        );
      }
      return status;
    },
  });
}

/** Removes leftover `daemon.sock` / `state.json` when no live daemon owns them. */
export function cleanDeadDiscordDaemonFiles(
  identity?: NamedIdentity,
): Promise<boolean> {
  return cleanDeadDaemonFiles({
    lockPath: startLockPath(identity),
    socketPath: discordDaemonPaths(identity).socket,
    statePath: discordDaemonPaths(identity).state,
    marker: DISCORD_DAEMON_MARKER,
    readState: () => readDiscordDaemonState(identity),
    probeStatus: () => probeDiscordDaemonStatus(identity),
  });
}

function assertCompatibleRunningDaemon(
  status: StatusResponse,
  options: { passwordLogin: boolean; userOnly: boolean },
): void {
  if (options.passwordLogin) {
    throw new Error(
      `Discord daemon is already running (pid ${String(status.pid)}). Use 'toolkit discord daemon stop' before starting --password-login.`,
    );
  }
  if (options.userOnly && status.identities.bot !== undefined) {
    throw new Error(
      `Discord daemon is already running with bot credentials (pid ${String(status.pid)}). Use 'toolkit discord daemon stop' before starting --user-only.`,
    );
  }
}

export async function awaitDiscordDaemonReady(
  exitCode: () => number | null,
  timeoutMs: number = STARTUP_TIMEOUT_MS,
  identity?: NamedIdentity,
): Promise<StatusResponse> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await Bun.sleep(300);
    const code = exitCode();
    if (code !== null) {
      const logs = `. Logs: ${discordDaemonLogPath(identity)}`;
      throw (
        discordLoginErrorForExit(code, logs) ??
        new Error(`Daemon exited early with code ${String(code)}${logs}`)
      );
    }
    try {
      const status = await probeDiscordDaemonStatus(identity);
      if (status !== null) {
        return status;
      }
    } catch {
      // Socket exists or returned non-200 while starting up; keep polling.
    }
  }
  throw new Error(
    `Daemon did not become ready in ${String(Math.round(timeoutMs / 1000))}s. Logs: ${discordDaemonLogPath(identity)}`,
  );
}

/** A named daemon's environment: its own token, resolved here, and no other. */
async function namedDaemonEnvironment(
  identity: NamedIdentity,
): Promise<Record<string, string>> {
  const { credential } = NAMED_IDENTITIES[identity];
  let values: Record<string, string>;
  try {
    values = await resolveCredentialValues([credential]);
  } catch (error) {
    throw missingIdentityTokenError(identity, error);
  }
  return discordDaemonEnvironment(
    { ...Bun.env, ...values },
    { passwordLogin: false, userOnly: false, identity },
  );
}

/**
 * Serializes concurrent Discord daemon starts across CLI processes, cleans up
 * dead stale `daemon.sock` / `state.json` files from prior crashes, kills
 * wedged children on timeout, and attaches when a sibling caller started it.
 */
export function ensureDiscordDaemon(
  options: {
    ttlSeconds?: number;
    passwordLogin?: boolean;
    userOnly?: boolean;
    identity?: NamedIdentity | undefined;
  } = {},
): Promise<{ status: StatusResponse; started: boolean }> {
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const passwordLogin = options.passwordLogin === true;
  const userOnly = options.userOnly === true;
  if (passwordLogin && userOnly) {
    return Promise.reject(
      new Error("Choose --password-login or --user-only, not both"),
    );
  }
  const { identity } = options;
  if (identity !== undefined && (passwordLogin || userOnly)) {
    return Promise.reject(
      new Error(
        `--as ${identity} has its own token; drop --password-login or --user-only`,
      ),
    );
  }
  const paths = discordDaemonPaths(identity);

  return withDaemonStartLock(
    {
      lockPath: startLockPath(identity),
      timeoutMs: STARTUP_TIMEOUT_MS + 15_000,
    },
    async () => {
      const attached = await attachRunningDaemon({
        label: "Discord daemon",
        marker: DISCORD_DAEMON_MARKER,
        readState: () => readDiscordDaemonState(identity),
        probeStatus: () => probeDiscordDaemonStatus(identity),
        validate: (status) => {
          assertCompatibleRunningDaemon(status, { passwordLogin, userOnly });
        },
      });
      if (attached !== null) {
        return { status: attached, started: false };
      }

      const env =
        identity === undefined
          ? discordDaemonEnvironment(Bun.env, { passwordLogin, userOnly })
          : await namedDaemonEnvironment(identity);
      env["TOOLKIT_DISCORD_TTL_SECONDS"] = String(ttlSeconds);
      if (identity === undefined) {
        assertDaemonCredentials(passwordLogin, userOnly);
      }

      await mkdir(paths.logs, { recursive: true });
      await rm(paths.socket, { force: true });
      await rm(paths.state, { force: true });

      const [command, ...args] = serveArgv(passwordLogin, userOnly, identity);
      if (command === undefined) {
        throw new Error("could not determine daemon command");
      }

      // Detached + stdio ignore: the daemon writes its own logs to its log directory.
      const child = Bun.spawn([command, ...args], {
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
        env,
        windowsHide: true,
      });

      try {
        const status = await awaitDiscordDaemonReady(
          () => child.exitCode,
          STARTUP_TIMEOUT_MS,
          identity,
        );
        return { status, started: true };
      } catch (error) {
        await cleanupFailedDaemonStart({
          pid: child.pid,
          exitCode: child.exitCode,
          socketPath: paths.socket,
          statePath: paths.state,
        });
        throw error;
      } finally {
        child.unref();
      }
    },
  );
}

export function stopDiscordDaemon(identity?: NamedIdentity): Promise<void> {
  return shutdownUnixDaemon({
    lockPath: startLockPath(identity),
    socketPath: discordDaemonPaths(identity).socket,
    statePath: discordDaemonPaths(identity).state,
    marker: DISCORD_DAEMON_MARKER,
    waitMs: 5000,
    readState: () => readDiscordDaemonState(identity),
    probeStatus: () => probeDiscordDaemonStatus(identity),
  });
}
