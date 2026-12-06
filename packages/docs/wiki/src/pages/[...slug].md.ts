import type { APIContext, GetStaticPathsResult } from "astro";
import {
  loadSortedWikiDocs,
  renderWikiMarkdownDocument,
  wikiDocSlug,
  type WikiDocEntry,
} from "#lib/wiki-llms.ts";

type Props = {
  doc: WikiDocEntry;
};

export async function getStaticPaths(): Promise<GetStaticPathsResult> {
  const docs = await loadSortedWikiDocs();
  return docs.map((doc) => ({
    params: { slug: wikiDocSlug(doc.id) },
    props: { doc },
  }));
}

export function GET(context: APIContext<Props>): Response {
  if (context.site === undefined) {
    throw new Error("Missing site URL in wiki astro.config.ts");
  }
  return new Response(
    renderWikiMarkdownDocument(context.props.doc, context.site.origin),
    {
      headers: { "Content-Type": "text/markdown; charset=utf-8" },
    },
  );
}
