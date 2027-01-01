/** Growth village farm. Mount `plot`, lot 11x11, front at +z. Seeds 1 and 2. */
import { farm, FARMS } from "./lib/farms.ts";
import { growth } from "./lib/growth.ts";

export default farm(growth, FARMS.growth);
