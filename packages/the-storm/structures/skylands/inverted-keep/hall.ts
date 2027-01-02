/**
 * Inverted Keep, feasting hall. Middle floor: 29 wide, 16 per storey.
 *
 * Origin: the axis, at the join plane (the walking level of the floor above).
 * Fills y -17 .. -2, plus the stair in the central 5x5 at y -1. Battlements
 * hang to y -21, a glazed bay reaches z 16. The next part goes at y -16.
 *
 * In every middle floor the stair from above ends at a landing (feet y -8) and
 * the stair down starts at the front of the floor (feet y -16), so any order of
 * floors joins and no stair passes a room by.
 *
 * The warders' stair is the turn between those two, in the same 5x5. Its two
 * iron doors on the landing (x -2 .. -1, feet y -8, z 3) open by pressure plates
 * that lie on the stair side only. So it is a way back up, never a way down.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { hall } from "./lib/hall.ts";

const build = ((ctx) => {
  hall(ctx);
}) satisfies BuildProgram;
export default build;
