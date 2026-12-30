import { Gauge } from "prom-client";
import { register } from "@shepherdjerred/streambot/observability/metrics-registry.ts";

/** Number of logged-in Discord playback userbots currently ready in the pool (0 = playback dead). */
export const userbotPoolReady = new Gauge({
  name: "streambot_userbot_pool_ready",
  help: "Number of logged-in Discord playback userbots currently ready in the pool",
  registers: [register],
});
userbotPoolReady.set(0);

export function setUserbotPoolReady(size: number): void {
  userbotPoolReady.set(size);
}
