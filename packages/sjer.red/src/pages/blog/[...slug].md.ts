import type { APIContext, GetStaticPathsResult } from "astro";
import {
  formatPostMarkdown,
  getPublishedPosts,
  type PublishedPost,
} from "@src/lib/published-posts";

type Props = {
  post: PublishedPost;
};

export async function getStaticPaths(): Promise<GetStaticPathsResult> {
  const posts = await getPublishedPosts();
  return posts.map((post) => ({
    params: { slug: post.id },
    props: { post },
  }));
}

export function GET(context: APIContext<Props>): Response {
  if (context.site === undefined) {
    throw new Error("site is undefined");
  }
  return new Response(
    formatPostMarkdown(context.props.post, context.site.origin),
    {
      headers: { "Content-Type": "text/markdown; charset=utf-8" },
    },
  );
}
