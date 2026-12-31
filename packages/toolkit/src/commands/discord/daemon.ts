import { discordDaemonPaths } from "#lib/discord/ipc.ts";
import type { NamedIdentity } from "#lib/discord/identity.ts";
import { renderStatus } from "#lib/discord/render.ts";
import {
  cleanDeadDiscordDaemonFiles,
  ensureDiscordDaemon,
  probeDiscordDaemonStatus,
  stopDiscordDaemon,
} from "#lib/discord/spawn.ts";

export async function daemonStartCommand(options: {
  ttlSeconds: number;
  passwordLogin?: boolean;
  userOnly?: boolean;
  identity?: NamedIdentity | undefined;
}): Promise<void> {
  const { status, started } = await ensureDiscordDaemon(options);
  console.log(renderStatus(status));
  console.log(
    started
      ? "\nDaemon started. Tokens stay in daemon memory — no further op calls needed this session."
      : "\nDaemon already running; attached to existing session.",
  );
}

export async function daemonStopCommand(
  identity?: NamedIdentity,
): Promise<void> {
  await stopDiscordDaemon(identity);
  console.log("Discord daemon stopped.");
}

export async function daemonStatusCommand(options: {
  json: boolean;
  identity?: NamedIdentity | undefined;
}): Promise<void> {
  const status = await probeDiscordDaemonStatus(options.identity);
  if (status === null) {
    await cleanDeadDiscordDaemonFiles(options.identity);
    console.log(
      options.identity === undefined
        ? "Discord daemon is not running."
        : `Discord daemon for "${options.identity}" is not running.`,
    );
    process.exitCode = 1;
    return;
  }
  if (options.json) {
    console.log(JSON.stringify(status, null, 2));
    return;
  }
  console.log(renderStatus(status));
  console.log(`\nLogs: ${discordDaemonPaths(options.identity).logs}`);
}
