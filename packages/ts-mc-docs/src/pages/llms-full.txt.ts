import type { APIContext } from "astro";
import { collectStormDocs, serializeStormDoc } from "#src/storm-llms.ts";

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("Missing site URL in ts-mc-docs astro.config.ts");
  }
  const origin = context.site.origin;
  const records = await collectStormDocs(origin);
  const preamble = [
    "# The Storm — Complete Player Documentation",
    "",
    `Directory: ${origin}/llms.txt`,
    "",
  ].join("\n");
  const pages = records
    .map((record) => serializeStormDoc(record))
    .join("\n---\n\n");

  return new Response(`${preamble}${pages}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
