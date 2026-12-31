import { z } from "astro/zod";
import type { SeasonalEvent } from "@shepherdjerred/storm-theme/seasonal-calendar";

const source = new URL(
  "../../the-storm/server/owned/plugins/TheStorm/seasonal.yml",
  import.meta.url,
);
const output = new URL("../.cache/seasonal-calendar.json", import.meta.url);
const text = z.string().trim().min(1);
const monthDay = z
  .string()
  .refine((value) => z.iso.date().safeParse(`2025-${value}`).success);
const calendar = z.object({
  timeZone: z.literal("America/Los_Angeles"),
  events: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9_]*$/u),
        title: text,
        theme: z.string().regex(/^[a-z][a-z0-9_-]*$/u),
        firstDay: monthDay,
        lastDay: monthDay,
        copy: z.object({ tagline: text }),
        activities: z.array(z.object({ name: text })).min(1),
      }),
    )
    .min(1),
});

export function projectSeasonalCalendar(value: unknown): SeasonalEvent[] {
  const { events } = calendar.parse(value);
  const ids = new Set<string>();
  return events
    .toSorted((left, right) => left.firstDay.localeCompare(right.firstDay))
    .map(({ id, title, theme, firstDay, lastDay, copy, activities }) => {
      if (ids.has(id)) throw new Error(`Duplicate seasonal event id ${id}`);
      ids.add(id);
      // The source wraps its plain descriptions in MiniMessage color tags.
      const tagline = copy.tagline.replaceAll(/<\/?[a-z_]+>/giu, "").trim();
      return {
        id,
        title,
        theme,
        firstDay,
        lastDay,
        tagline,
        activities: activities.map(({ name }) => name),
      };
    });
}

if (import.meta.main) {
  const events = projectSeasonalCalendar(
    Bun.YAML.parse(await Bun.file(source).text()),
  );
  const rendered = `${JSON.stringify(events, null, 2)}\n`;
  const file = Bun.file(output);
  if (!(await file.exists()) || (await file.text()) !== rendered) {
    await Bun.write(output, rendered, { createPath: true });
  }
}
