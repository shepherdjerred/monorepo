import { z } from "astro/zod";

// Mirrors the Essentials field guide resource loaded by /docs.
const nonBlank = z.string().refine((value) => value.trim() !== "", {
  message: "must not be blank",
});

const FieldGuideLinkSchema = z.strictObject({
  label: nonBlank,
  path: z
    .string()
    .regex(/^\/(?:[a-z0-9_-]+\/)+$/u, "must be a site-relative page path"),
});

const FieldGuideSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, "must be a lowercase slug")
    .refine(
      (id) => id !== "help" && id !== "list",
      "help and list are reserved",
    ),
  title: nonBlank.pipe(z.string().max(32)),
  pages: z.array(nonBlank).min(1).max(100),
  links: z.array(FieldGuideLinkSchema).min(1).max(3),
});

export const FieldGuideFileSchema = z
  .strictObject({ topics: z.array(FieldGuideSchema).min(1).max(7) })
  .refine(
    ({ topics }) => new Set(topics.map(({ id }) => id)).size === topics.length,
    "topic IDs must be unique",
  );
