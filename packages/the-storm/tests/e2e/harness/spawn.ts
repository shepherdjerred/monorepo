import { z } from "zod";

/** Position where the server sends first-time players. */
export const { newcomerSpawn } = z
  .object({ newcomerSpawn: z.object({ x: z.number(), z: z.number() }) })
  .parse(
    Bun.YAML.parse(
      await Bun.file(
        new URL(
          "../../../server/owned/plugins/TheStorm/essentials.yml",
          import.meta.url,
        ),
      ).text(),
    ),
  );
