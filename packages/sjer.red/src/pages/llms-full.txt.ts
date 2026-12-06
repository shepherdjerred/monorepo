import type { APIContext } from "astro";
import {
  formatPostMarkdown,
  getPublishedPosts,
} from "@src/lib/published-posts";

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("site is undefined");
  }
  const origin = context.site.origin;
  const posts = await getPublishedPosts();

  const header = [
    "# Jerred Shepherd (sjer.red) — Full Blog & TIL Corpus",
    "",
    `Index: ${origin}/llms.txt`,
    "",
  ].join("\n");

  const body = posts
    .map((post) => formatPostMarkdown(post, origin))
    .join("\n---\n\n");

  return new Response(`${header}${body}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
