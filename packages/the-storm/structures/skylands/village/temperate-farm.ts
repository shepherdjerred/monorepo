/** Temperate village farm. Mount `plot`, lot 11x11, front at +z. Seeds 1 and 2. */
import { farm, FARMS } from "./lib/farms.ts";
import { temperate } from "./lib/temperate.ts";

export default farm(temperate, FARMS.temperate);
