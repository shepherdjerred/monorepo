import { getCollection } from "astro:content";
import { z } from "astro/zod";
import { expandCommandLists, loadCommandCatalog } from "./command-catalog.ts";
import { expandFieldGuides, loadFieldGuides } from "./field-guides.ts";

export type StormDocRecord = {
  slug: string;
  title: string;
  description: string;
  body: string;
  section: string;
  htmlUrl: string;
  markdownUrl: string;
};

const StormDocSchema = z.object({
  id: z.string(),
  data: z.object({
    title: z.string(),
    description: z.string().optional(),
  }),
  body: z.string().optional(),
});

const SECTION_LABELS: ReadonlyMap<string, string> = new Map([
  ["general", "Start here & general"],
  ["survival", "Survival & worlds"],
  ["homes", "Homes, camps & locks"],
  ["trading", "Trading & shops"],
  ["everyday", "Storage & sorting"],
  ["progression", "Progression, skills & spells"],
  ["adventures", "Quests & adventures"],
  ["games", "Minigames"],
  ["commands", "Command reference"],
  ["community", "Community"],
]);

const SECTION_ORDER = [
  "general",
  "survival",
  "homes",
  "trading",
  "everyday",
  "progression",
  "adventures",
  "games",
  "commands",
  "community",
] as const;

export function normalizeStormSlug(rawId: string): string {
  const trimmed = rawId.replaceAll(/^\/+|\/+$/gu, "").replace(/\/index$/u, "");
  return trimmed === "" || trimmed === "index" ? "index" : trimmed;
}

function resolveSection(slug: string): string {
  if (!slug.includes("/")) {
    return "general";
  }
  const top = slug.slice(0, slug.indexOf("/"));
  return SECTION_LABELS.has(top) ? top : "general";
}

export async function collectStormDocs(
  origin: string,
): Promise<StormDocRecord[]> {
  const [raw, catalog, topics] = await Promise.all([
    // Starlight builds no page for a draft, so the mirrors leave it out too.
    getCollection("docs", ({ data }) => !data.draft),
    loadCommandCatalog(),
    loadFieldGuides(),
  ]);
  return z
    .array(StormDocSchema)
    .parse(raw)
    .map((entry) => {
      const slug = normalizeStormSlug(entry.id);
      return {
        slug,
        title: entry.data.title,
        description: (entry.data.description ?? "").trim(),
        body: expandFieldGuides(
          expandCommandLists(entry.body ?? "", catalog),
          topics,
        ).trim(),
        section: resolveSection(slug),
        htmlUrl: slug === "index" ? `${origin}/` : `${origin}/${slug}/`,
        markdownUrl: `${origin}/${slug}.md`,
      };
    })
    .toSorted((a, b) => a.slug.localeCompare(b.slug));
}

export function groupStormDocsBySection(
  records: readonly StormDocRecord[],
): { heading: string; items: StormDocRecord[] }[] {
  const bySection = new Map<string, StormDocRecord[]>();
  for (const record of records) {
    const bucket = bySection.get(record.section);
    if (bucket === undefined) {
      bySection.set(record.section, [record]);
    } else {
      bucket.push(record);
    }
  }
  const grouped: { heading: string; items: StormDocRecord[] }[] = [];
  for (const key of SECTION_ORDER) {
    const items = bySection.get(key);
    if (items !== undefined && items.length > 0) {
      grouped.push({
        heading: SECTION_LABELS.get(key) ?? key,
        items,
      });
    }
  }
  return grouped;
}

export function serializeStormDoc(record: StormDocRecord): string {
  const blocks = [`# ${record.title}`];
  if (record.description.length > 0) {
    blocks.push(`> ${record.description}`);
  }
  blocks.push(`Page: ${record.htmlUrl}`);
  if (record.body.length > 0) {
    blocks.push(record.body);
  }
  return `${blocks.join("\n\n")}\n`;
}
