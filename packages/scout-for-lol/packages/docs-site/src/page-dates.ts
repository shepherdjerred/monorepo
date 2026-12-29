import { env } from "node:process";
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { getEntry } from "astro:content";
import { z } from "astro/zod";

// Route metadata must be accurate even when the custom footer omits the date.
const raw = env.SCOUT_PAGE_DATES;
const dates =
  raw === undefined
    ? undefined
    : z
        .record(
          z.string().startsWith("src/content/docs/"),
          z.int().positive().max(8_640_000_000_000_000),
        )
        .parse(JSON.parse(raw));

export const onRequest = defineRouteMiddleware(async ({ locals }, next) => {
  const route = locals.starlightRoute;
  const { data, filePath, id } = route.entry;
  if (dates !== undefined) {
    const ms = dates[filePath];
    if (id === "404" && !(await getEntry("docs", "404"))) {
      route.lastUpdated = undefined;
    } else if (ms === undefined) {
      throw new Error(`Missing SCOUT_PAGE_DATES entry for ${filePath}`);
    } else if (data.lastUpdated === undefined || data.lastUpdated === true) {
      route.lastUpdated = new Date(ms);
    }
  }
  await next();
});
