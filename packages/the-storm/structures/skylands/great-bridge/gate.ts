/**
 * Broken Great Bridge, gatehouse at either end. Mount `plot`; the front faces
 * the gap. Box x -11 to 11, y -4 to 31, z -12 to 7. The road runs through on z.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { gatehouse } from "./lib/gate.ts";

const gate = ((ctx) => {
  gatehouse(ctx);
}) satisfies BuildProgram;

export default gate;
