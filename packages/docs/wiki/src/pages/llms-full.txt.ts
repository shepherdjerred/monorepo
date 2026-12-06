import type { APIContext } from "astro";
import {
  loadSortedWikiDocs,
  renderWikiMarkdownDocument,
} from "#lib/wiki-llms.ts";

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("Missing site URL in wiki astro.config.ts");
  }
  const origin = context.site.origin;
  const docs = await loadSortedWikiDocs();
  const intro = `# Jerred's Systems Wiki — Full Corpus\n\nIndex: ${origin}/llms.txt\n\n`;
  const corpus = docs
    .map((doc) => renderWikiMarkdownDocument(doc, origin))
    .join("\n---\n\n");

  return new Response(`${intro}${corpus}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
