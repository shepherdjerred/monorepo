import {
  docker,
  serverLogs,
} from "@shepherdjerred/mc-harness/providers/docker/docker-cli.ts";
import { publishedPort } from "@shepherdjerred/mc-harness/providers/docker/paper-container.ts";
import type { Bot } from "mineflayer";
import { connectBot, waitUntil } from "#e2e/harness/bot.ts";
import type { ServerInfo } from "#e2e/harness/paper/server-info.ts";
import { RconClient } from "#e2e/harness/rcon.ts";

/**
 * Stops and starts an owned server, then joins again. Its ports can change.
 *
 * @param whileStopped runs between the stop and the start
 */
export async function restart(
  server: ServerInfo,
  rcon: RconClient,
  username: string,
  whileStopped?: (containerId: string) => Promise<void>,
): Promise<{ rcon: RconClient; bot: Bot }> {
  if (server.kind !== "container")
    throw new Error("Restarting needs an owned disposable Docker server");
  const before = await serverLogs(server);
  const boots = before.match(/Done \(/gu)?.length ?? 0;
  rcon.close();
  await docker(["stop", "--time", "60", server.containerId]);
  await whileStopped?.(server.containerId);
  await docker(["start", server.containerId]);
  await waitUntil(
    "Paper starts again",
    async () => {
      const logs = await serverLogs(server);
      return (logs.match(/Done \(/gu)?.length ?? 0) > boots;
    },
    180_000,
  );
  const control = await publishedPort(server.containerId, 25_575);
  const game = await publishedPort(server.containerId, 25_565);
  return {
    rcon: await RconClient.connect({
      ...control,
      password: server.rconPassword,
      timeoutMs: 15_000,
    }),
    bot: await connectBot({ ...game, username }),
  };
}
