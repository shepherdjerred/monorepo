/**
 * Inverted Keep, armoury and sparring floor. Middle floor: 29 wide, 16 per
 * storey; turrets on three faces reach 21 out and hang to y -38.
 *
 * Origin and joins as in hall.ts. The next part goes at y -16. The floor is
 * kept clear between the stair and the walls for fights.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { armoury } from "./lib/armoury.ts";

const build = ((ctx) => {
  armoury(ctx);
}) satisfies BuildProgram;
export default build;
