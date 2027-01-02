/** Where the garrison of the Inverted Keep stands. */
import {
  stand,
  type Stand,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import type { Kit } from "./kit.ts";

/** The feet of the lower floor in every storey. */
const FEET = -16;

/**
 * A hall with its guards, and the way down that stays shut until they fall: the
 * two cells at the front of the stair head.
 */
export function garrison(
  k: Kit,
  guards: readonly (readonly [x: number, z: number])[],
): void {
  name(k, [
    ["hall", -3, FEET, 5],
    ...guards.map(([x, z]): Stand => ["guard", x, FEET, z]),
    ["gate", -1, FEET, 3],
    ["gate", 0, FEET, 3],
  ]);
}

/** Names cells at the height where this part of the keep hangs. */
export function name(k: Kit, spots: readonly Stand[]): void {
  stand(
    k.ctx,
    spots.map(([what, x, y, z]): Stand => [what, x, y + k.dy, z]),
  );
}
