import { expect, test } from "vitest";
import { z } from "zod";
import { StormSeasonalCalendar } from "./storm-seasonal-calendar.ts";

const ThemeWindows = z.object({
  timeZone: z.string(),
  themes: z.array(
    z.object({
      id: z.string(),
      window: z.tuple([z.number().int(), z.number().int()]).nullable(),
    }),
  ),
});

test("the shipped Storm calendar uses compatible website themes", async () => {
  const calendarPath = new URL(
    import.meta
      .resolve("@shepherdjerred/the-storm/server/owned/plugins/TheStorm/seasonal.yml"),
  );
  const catalogPath = new URL(
    "../../../storm-theme/catalog.json",
    import.meta.url,
  );
  const [yaml, json] = await Promise.all([
    Bun.file(calendarPath).text(),
    Bun.file(catalogPath).json(),
  ]);
  const calendar = StormSeasonalCalendar.parse(Bun.YAML.parse(yaml));
  const catalog = ThemeWindows.parse(json);
  expect(calendar.timeZone).toBe(catalog.timeZone);
  for (const event of calendar.events) {
    const theme = catalog.themes.find(({ id }) => id === event.theme);
    if (theme === undefined)
      throw new Error(`${event.id} refers to unknown theme ${event.theme}`);
    if (theme.window === null) continue;
    const [start, end] = theme.window;
    const firstDay = Number(event.firstDay.replace("-", ""));
    const lastDay = Number(event.lastDay.replace("-", ""));
    expect(
      firstDay,
      `${event.id} starts before its theme`,
    ).toBeGreaterThanOrEqual(start);
    expect(lastDay, `${event.id} ends after its theme`).toBeLessThanOrEqual(
      end,
    );
    expect(
      firstDay,
      `${event.id} crosses New Year beyond its theme`,
    ).toBeLessThanOrEqual(lastDay);
  }
});
