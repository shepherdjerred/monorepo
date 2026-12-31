import type { Settings } from "#account/web/trpc.ts";

export type Category = Settings["categories"][number];

/** The categories with a setting that has every word, and only those settings. */
export function matchingCategories(
  categories: readonly Category[],
  search: string,
): Category[] {
  const words = search.toLowerCase().split(/\s+/u).filter(Boolean);
  return categories
    .map((category) => ({
      ...category,
      settings: category.settings.filter((setting) => {
        const text =
          `${category.label} ${setting.label} ${setting.description}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }),
    }))
    .filter(({ settings }) => settings.length > 0);
}
