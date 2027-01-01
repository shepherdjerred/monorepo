/** Where the brood of the hollow comes from, and where it is fought. */
import { ARENA, HIGH_BURROWS, LOW_BURROWS, pathAt } from "./dig.ts";
import { polar, type Timber } from "./timber.ts";

export function brood({ ctx, free, solid }: Timber): void {
  /** The first cell on a line out from the middle where something can stand. */
  const stand = (
    name: string,
    [degrees, feet]: readonly [number, number],
    reach: readonly number[],
  ): void => {
    for (const r of reach) {
      const [a, b] = polar(degrees, r);
      const [x, z] = [Math.round(a), Math.round(b)];
      if (!free(x, feet, z) || !free(x, feet + 1, z) || !solid(x, feet - 1, z))
        continue;
      ctx.spot(name, x, feet, z);
      return;
    }
    throw new Error(`Nothing can stand at ${name}`);
  };
  ctx.spot("floor", 0, ARENA, 0);
  const burrows = [
    ...LOW_BURROWS.map(([b, feet]) => [b, feet, 17.5] as const),
    ...HIGH_BURROWS.map((b) => [b, Math.floor(pathAt(b)), 20] as const),
  ];
  for (const [k, [b, feet, r]] of burrows.entries())
    stand(`burrow-${(k + 1).toString()}`, [b, feet], [r, r + 0.7, r - 0.8]);
  for (const b of [35, 85, 140, 195, 245, 325])
    stand("pool", [b, ARENA], [10.5, 9.5, 8.5]);
  const [x, z] = polar(200, 7);
  ctx.spot("web", Math.round(x), ARENA + 6, Math.round(z));
}
