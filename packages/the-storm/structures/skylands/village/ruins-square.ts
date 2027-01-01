/** Ruins village square. Mount `plot`, radius 9, flush with the ground. Seeds 1 and 2. */
import { square } from "./lib/squares.ts";
import { ruins } from "./lib/ruins.ts";
import { ruinsSquares } from "./lib/ruins-square.ts";

export default square(ruins, ruinsSquares);
