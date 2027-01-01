/** Growth village square. Mount `plot`, radius 9, flush with the ground. Seeds 1 and 2. */
import { square } from "./lib/squares.ts";
import { growth } from "./lib/growth.ts";
import { growthSquares } from "./lib/growth-square.ts";

export default square(growth, growthSquares);
