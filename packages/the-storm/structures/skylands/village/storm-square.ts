/** Storm village square. Mount `plot`, radius 9, flush with the ground. Seeds 1 and 2. */
import { square } from "./lib/squares.ts";
import { storm } from "./lib/storm.ts";
import { stormSquares } from "./lib/storm-square.ts";

export default square(storm, stormSquares);
