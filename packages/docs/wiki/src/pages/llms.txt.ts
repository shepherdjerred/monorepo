import type { APIContext } from "astro";
import {
  DIATAXIS_QUADRANTS,
  loadSortedWikiDocs,
  wikiDocSlug,
  wikiHtmlUrl,
  wikiMarkdownUrl,
  type WikiDocEntry,
} from "#lib/wiki-llms.ts";

function formatEntryLine(doc: WikiDocEntry, origin: string): string {
  const html = wikiHtmlUrl(origin, doc.id);
  const md = wikiMarkdownUrl(origin, doc.id);
  const summary = doc.description.length > 0 ? `: ${doc.description}` : "";
  return `- [${doc.title}](${html}) ([markdown](${md}))${summary}`;
}

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("Missing site URL in wiki astro.config.ts");
  }
  const origin = context.site.origin;
  const docs = await loadSortedWikiDocs();
  const rootDoc = docs.find((doc) => wikiDocSlug(doc.id) === "index");

  const sections: string[] = [
    "# Jerred's Systems Wiki",
    "",
    "> A terse, visual map of Jerred's monorepo, infrastructure, and engineering decisions, organized by Diátaxis quadrant.",
    "",
    `Full markdown corpus: ${origin}/llms-full.txt`,
    "",
  ];

  if (rootDoc !== undefined) {
    sections.push("## Overview", "", formatEntryLine(rootDoc, origin), "");
  }

  for (const quadrant of DIATAXIS_QUADRANTS) {
    const matching = docs.filter((doc) =>
      wikiDocSlug(doc.id).startsWith(`${quadrant.key}/`),
    );
    if (matching.length === 0) {
      continue;
    }
    sections.push(
      `## ${quadrant.heading}`,
      "",
      ...matching.map((doc) => formatEntryLine(doc, origin)),
      "",
    );
  }

  return new Response(sections.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
