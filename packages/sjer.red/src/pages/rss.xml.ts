import rss from "@astrojs/rss";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import { getCollection } from "astro:content";
import sanitizeHtml from "sanitize-html";
import type { APIContext } from "astro";
import { z } from "zod";

const PostDataSchema = z.object({
  title: z.string(),
  date: z.coerce.date(),
  description: z.string().optional(),
  isDraft: z.boolean(),
});

const PostSchema = z.object({
  id: z.string(),
  data: PostDataSchema,
  body: z.string().optional(),
});

const PostArraySchema = z.array(PostSchema);

export async function GET(context: APIContext) {
  const blog = PostArraySchema.parse(await getCollection("blog"));
  const til = PostArraySchema.parse(await getCollection("til"));

  if (context.site === undefined) {
    throw new Error("site is undefined");
  }

  const processor = await createMarkdownProcessor();
  const published = [...blog, ...til]
    .toSorted(
      (left, right) => right.data.date.getTime() - left.data.date.getTime(),
    )
    .filter((post) => !post.data.isDraft);

  const items = await Promise.all(
    published.map(async (post) => {
      const rendered = await processor.render(post.body ?? "");
      return {
        title: post.data.title,
        pubDate: post.data.date,
        description: post.data.description,
        link: `/blog/${post.id}/`,
        content: sanitizeHtml(rendered.code),
      };
    }),
  );

  return rss({
    title: "Jerred's Blog",
    description: "My personal blog",
    site: context.site,
    items,
    stylesheet: "/rss-styles.xsl",
  });
}
