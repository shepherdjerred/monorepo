import { getCollection } from "astro:content";
import { z } from "zod";

export type PublishedPost = {
  id: string;
  title: string;
  date: Date;
  description: string;
  body: string;
};

const EntryCollectionSchema = z.array(
  z.object({
    id: z.string(),
    body: z.string().optional(),
    data: z.object({
      title: z.string(),
      date: z.coerce.date(),
      description: z.string().optional(),
      isDraft: z.boolean().default(false),
    }),
  }),
);

export async function getPublishedPosts(): Promise<PublishedPost[]> {
  const rawBlog: unknown = await getCollection("blog");
  const rawTil: unknown = await getCollection("til");
  const parsed = [
    ...EntryCollectionSchema.parse(rawBlog),
    ...EntryCollectionSchema.parse(rawTil),
  ];

  return parsed
    .filter((entry) => !entry.data.isDraft)
    .map((entry) => ({
      id: entry.id,
      title: entry.data.title,
      date: entry.data.date,
      description: entry.data.description ?? "",
      body: (entry.body ?? "").trim(),
    }))
    .toSorted((left, right) => right.date.getTime() - left.date.getTime());
}

export function formatPostMarkdown(
  post: PublishedPost,
  origin: string,
): string {
  const isoDate = post.date.toISOString().slice(0, 10);
  const htmlUrl = `${origin}/blog/${post.id}/`;
  const lines = [`# ${post.title}`, ""];
  if (post.description.length > 0 && post.description !== post.title) {
    lines.push(`> ${post.description}`, "");
  }
  lines.push(`- Date: ${isoDate}`, `- URL: ${htmlUrl}`, "");
  if (post.body.length > 0) {
    lines.push(post.body, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
