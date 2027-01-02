/**
 * Inverted Keep, panopticon of fourteen cells round a guard stair. Middle floor: 29 wide, 16 per
 * storey; booms and cages reach 20 out and hang to y -26.
 *
 * Origin and joins as in hall.ts. The next part goes at y -16.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { cells } from "./lib/cells.ts";

const build = ((ctx) => {
  cells(ctx);
}) satisfies BuildProgram;
export default build;
