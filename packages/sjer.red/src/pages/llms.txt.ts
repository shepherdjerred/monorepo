import type { APIContext } from "astro";
import { getPublishedPosts } from "@src/lib/published-posts";

export async function GET(context: APIContext): Promise<Response> {
  if (context.site === undefined) {
    throw new Error("site is undefined");
  }
  const origin = context.site.origin;
  const posts = await getPublishedPosts();

  const lines = [
    "# Jerred Shepherd (sjer.red)",
    "",
    "> Personal website, engineering blog, TIL notes, projects, and bookmarks of Jerred Shepherd.",
    "",
    `Full markdown corpus: ${origin}/llms-full.txt`,
    "",
    "## Core pages",
    "",
    `- [Home & About](${origin}/): Overview and bio of Jerred Shepherd`,
    `- [Blog](${origin}/blog/): Technical articles and Today I Learned notes`,
    `- [Projects](${origin}/projects/): Open-source and personal software projects`,
    `- [Bookmarks](${origin}/bookmarks/): Curated technical links and resources`,
    `- [Georgia Tech OMSCS](${origin}/gatech/): Course notes and reviews`,
    `- [LeetCode](${origin}/leetcode/): Algorithm and data-structure notes`,
    `- [RSS Feed](${origin}/rss.xml): XML feed of published posts`,
    "",
    "## Blog & TIL posts",
    "",
    ...posts.map((post) => {
      const isoDate = post.date.toISOString().slice(0, 10);
      const htmlUrl = `${origin}/blog/${post.id}/`;
      const mdUrl = `${origin}/blog/${post.id}.md`;
      const summary =
        post.description.length > 0 && post.description !== post.title
          ? ` — ${post.description}`
          : "";
      return `- [${post.title}](${htmlUrl}) ([markdown](${mdUrl})) (${isoDate})${summary}`;
    }),
    "",
  ];

  return new Response(lines.join("\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
