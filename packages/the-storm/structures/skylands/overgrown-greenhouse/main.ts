/**
 * A glasshouse the jungle has broken open. Mount `plot`, box x and z -11 to 11,
 * y -4 to 15.
 *
 * Three houses, dealt to seeds 1 to 3: a long barrel vault with a tree through
 * it, a round palm house with a pool, and a stepped cross with its front wing
 * fallen in.
 */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  footings,
  hideLights,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { crossHouse } from "./lib/cross.ts";
import { palmHouse } from "./lib/palm.ts";
import { vaultHouse } from "./lib/vault.ts";

const greenhouse = ((ctx) => {
  variant(ctx, [vaultHouse, palmHouse, crossHouse])(ctx);
  footings(ctx, [-11, 0, -11, 11, 0, 11], "mossy_cobblestone", 4);
  hideLights(ctx, [-11, 0, -11, 11, 15, 11]);
}) satisfies BuildProgram;

export default greenhouse;
