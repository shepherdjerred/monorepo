/**
 * Broken Great Bridge, hall on the middle pier. `part`: (0, 0, 0) is the first
 * air above the road on the pier's axis. The generator draws a round pier 17
 * wide under it, and the road may arrive from any direction between columns.
 * Box x and z -9 to 9, y -9 to 16.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { roundHall } from "./lib/hall.ts";

const pierHead = ((ctx) => {
  roundHall(ctx);
}) satisfies BuildProgram;

export default pierHead;
