/** Preview of the other pose. NOT for export. */
import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";
import { shield, sword } from "./lib/arms.ts";
import { crested } from "./lib/heads.ts";
import { KNEELING, kneeling } from "./lib/legs.ts";
import { island } from "./assembly.ts";
import { torso } from "./lib/torso.ts";

const build = ((ctx) => {
  kneeling(ctx);
  torso(ctx, KNEELING);
  crested(ctx, KNEELING);
  shield(ctx, KNEELING);
  sword(ctx, KNEELING);
  island(ctx);
}) satisfies BuildProgram;
export default build;
