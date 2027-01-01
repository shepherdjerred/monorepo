/** Temperate village square. Mount `plot`, radius 9, flush with the ground. Seeds 1 and 2. */
import { square } from "./lib/squares.ts";
import { temperate } from "./lib/temperate.ts";
import { temperateSquares } from "./lib/temperate-square.ts";

export default square(temperate, temperateSquares);
