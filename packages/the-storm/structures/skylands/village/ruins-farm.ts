/** Ruins village farm. Mount `plot`, lot 11x11, front at +z. Seeds 1 and 2. */
import { farm, FARMS } from "./lib/farms.ts";
import { ruins } from "./lib/ruins.ts";

export default farm(ruins, FARMS.ruins);
