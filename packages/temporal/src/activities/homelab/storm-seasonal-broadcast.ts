import { z } from "zod";
import { type SeasonalAnnouncement } from "#shared/storm-seasonal-calendar.ts";
import {
  kubectl,
  run,
  StatefulSetReplicas,
  type Command,
} from "./mining-reset-kubectl.ts";

const Broadcast = z.strictObject({
  eventId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  kind: z.enum(["reminder", "start", "lastDay"]),
});

export async function broadcastStormSeasonalWithCommand(
  announcement: unknown,
  command: Command,
): Promise<"sent" | "sleeping" | "paused"> {
  const { eventId, kind } = Broadcast.parse(announcement);
  const server = StatefulSetReplicas.parse(
    JSON.parse(
      await run(command, [
        "--request-timeout=15s",
        "-n",
        "minecraft-tsmc",
        "get",
        "statefulset",
        "minecraft-tsmc",
        "-o",
        "json",
      ]),
    ),
  );
  if (server.spec.replicas === 0 || (server.status?.readyReplicas ?? 0) === 0) {
    return "sleeping";
  }
  const response = await run(command, [
    "--request-timeout=15s",
    "-n",
    "minecraft-tsmc",
    "exec",
    "minecraft-tsmc-0",
    "-c",
    "minecraft-tsmc",
    "--",
    "rcon-cli",
    `seasonal broadcast ${eventId} ${kind}`,
  ]);
  const lines = new Set(response.split(/\r?\n/).map((line) => line.trim()));
  if (lines.has(`SEASONAL_BROADCAST SENT ${eventId} ${kind}`)) return "sent";
  if (lines.has(`SEASONAL_BROADCAST PAUSED ${eventId} ${kind}`))
    return "paused";
  throw new Error(
    `The Storm returned no matching seasonal broadcast acknowledgement for ${eventId} ${kind}`,
  );
}

export const stormSeasonalBroadcastActivities = {
  broadcastStormSeasonal: (
    announcement: Pick<SeasonalAnnouncement, "eventId" | "kind">,
  ) => broadcastStormSeasonalWithCommand(announcement, kubectl),
};

export type StormSeasonalBroadcastActivities =
  typeof stormSeasonalBroadcastActivities;
