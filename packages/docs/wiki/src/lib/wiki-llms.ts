import { getCollection } from "astro:content";
import { z } from "astro/zod";

export type WikiDocEntry = {
  id: string;
  title: string;
  description: string;
  body: string;
};

const WikiDocsCollectionSchema = z.array(
  z.object({
    id: z.string(),
    body: z.string().optional(),
    data: z.object({
      title: z.string(),
      description: z.string().optional(),
    }),
  }),
);

export const DIATAXIS_QUADRANTS = [
  { key: "tutorials", heading: "Tutorials" },
  { key: "how-to", heading: "How-to guides" },
  { key: "reference", heading: "Reference" },
  { key: "explanation", heading: "Explanation" },
] as const;

export function wikiDocSlug(id: string): string {
  const cleaned = id.replaceAll(/^\/+|\/+$/gu, "");
  return cleaned === "" || cleaned === "index" ? "index" : cleaned;
}

export function wikiHtmlUrl(origin: string, id: string): string {
  const slug = wikiDocSlug(id);
  return slug === "index" ? `${origin}/` : `${origin}/${slug}/`;
}

export function wikiMarkdownUrl(origin: string, id: string): string {
  return `${origin}/${wikiDocSlug(id)}.md`;
}

export async function loadSortedWikiDocs(): Promise<WikiDocEntry[]> {
  const rawDocs: unknown = await getCollection("docs");
  return WikiDocsCollectionSchema.parse(rawDocs)
    .map((entry) => ({
      id: entry.id,
      title: entry.data.title,
      description: (entry.data.description ?? "").trim(),
      body: (entry.body ?? "").trim(),
    }))
    .toSorted((left, right) =>
      wikiDocSlug(left.id).localeCompare(wikiDocSlug(right.id)),
    );
}

export function renderWikiMarkdownDocument(
  doc: WikiDocEntry,
  origin: string,
): string {
  const htmlUrl = wikiHtmlUrl(origin, doc.id);
  const parts = [`# ${doc.title}`, ""];
  if (doc.description.length > 0) {
    parts.push(`> ${doc.description}`, "");
  }
  parts.push(`Source: ${htmlUrl}`, "");
  if (doc.body.length > 0) {
    parts.push(doc.body, "");
  }
  return `${parts.join("\n").trimEnd()}\n`;
}
