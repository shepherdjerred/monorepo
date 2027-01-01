/** Frost village square. Mount `plot`, radius 9, flush with the ground. Seeds 1 and 2. */
import { square } from "./lib/squares.ts";
import { frost } from "./lib/frost.ts";
import { frostSquares } from "./lib/frost-square.ts";

export default square(frost, frostSquares);
