// One checkout's reservation in its own process, as concurrent workflow pods
// make them. Waits for the start file so every writer begins together, prints
// its verdict, and with `hold` keeps running until killed.
import { z } from "zod";
import { reserveSnapshot } from "#src/checkout/admission.ts";

const [parent, commit, bytes, ceiling, start, mode] = z
  .tuple([
    z.string(),
    z.string(),
    z.coerce.number(),
    z.coerce.number(),
    z.string(),
    z.enum(["once", "hold"]),
  ])
  .parse(Bun.argv.slice(2));
while (!(await Bun.file(start).exists())) await Bun.sleep(1);
const reserved = await reserveSnapshot({ parent, commit, bytes, ceiling });
await Bun.write(
  Bun.stdout,
  `${reserved === undefined ? "refused" : "admitted"}\n`,
);
if (mode === "hold") await Bun.sleep(60_000);
