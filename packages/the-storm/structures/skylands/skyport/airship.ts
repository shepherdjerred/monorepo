/**
 * The Skywright's airship, moored at the Skyport. Mount `part`.
 *
 * Origin: amidships on the centre line, first air above the main deck. The bow
 * points to +z. Place it with its origin at (19, 2, 28) in `main`'s frame, same
 * rotation: the gangway's foot then lands on the pier head's open edge at
 * x = 8, z = 26..28, and nothing overlaps.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { envelope, fins } from "./lib/envelope.ts";
import { hull, rigging } from "./lib/hull.ts";
import { nightLights } from "./lib/lights.ts";
import { createStyle } from "./lib/style.ts";

const airship = ((ctx) => {
  const s = createStyle(ctx);
  envelope(ctx);
  fins(ctx);
  hull(ctx, s);
  rigging(ctx, s);
  nightLights(ctx, [-13, -9, -27, 13, 28, 29]);
}) satisfies BuildProgram;

export default airship;
