import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { CategoryFileSchema, CommandFileSchema } from "./command-schema.ts";
import { FieldGuideFileSchema } from "./field-guide-schema.ts";

const docs = defineCollection({
  loader: glob({ base: "./src/content/docs", pattern: "**/*.{md,mdx}" }),
  schema: docsSchema(),
});

// The Storm plugin's language-neutral command catalog: one file per module,
// plus the /help categories in core. The plugin reads the same files at
// startup, so a docs build and the server agree on every command.
const commands = defineCollection({
  loader: glob({
    base: "../the-storm/plugin/modules",
    pattern: "*/src/main/resources/commands/*.yml",
    generateId: ({ entry }) => entry.slice(0, entry.indexOf("/")),
  }),
  schema: CommandFileSchema,
});

const commandCategories = defineCollection({
  loader: glob({
    base: "../the-storm/plugin/core/src/main/resources/commands",
    pattern: "categories.yml",
  }),
  schema: CategoryFileSchema,
});

const fieldGuides = defineCollection({
  loader: glob({
    base: "../the-storm/plugin/modules/essentials/src/main/resources/guides",
    pattern: "field-guides.yml",
  }),
  schema: FieldGuideFileSchema,
});

export const collections = { docs, commands, commandCategories, fieldGuides };
