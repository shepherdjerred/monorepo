import { env } from "node:process";
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { getEntry } from "astro:content";
import { wikiPageDates } from "./lib/wiki-page-dates.ts";

const pageDate = wikiPageDates(env.WIKI_PAGE_DATES);

export const onRequest = defineRouteMiddleware(async ({ locals }, next) => {
  if (pageDate !== undefined) {
    const route = locals.starlightRoute;
    const { id, data, filePath } = route.entry;
    // Starlight supplies a fictitious 404.md when there is no custom 404.
    route.lastUpdated =
      id === "404" && !(await getEntry("docs", "404"))
        ? undefined
        : pageDate(filePath, data.lastUpdated);
  }
  await next();
});
