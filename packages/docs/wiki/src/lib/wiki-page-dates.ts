import { z } from "astro/zod";

// A shallow checkout reports its boundary commit for older pages.
const pageDates = z.record(
  z.string().startsWith("src/content/docs/"),
  z.int().positive().max(8_640_000_000_000_000),
);

export function wikiPageDates(raw: string | undefined) {
  if (raw === undefined) return;
  const dates = pageDates.parse(JSON.parse(raw));
  return (filePath: string, override: boolean | Date | undefined) => {
    const ms = dates[filePath];
    if (ms === undefined) {
      throw new Error(`Missing WIKI_PAGE_DATES entry for ${filePath}`);
    }
    if (override === false) return;
    return override instanceof Date ? override : new Date(ms);
  };
}
