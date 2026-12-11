import { z } from "astro/zod";

// Mirrors the plugin's StrictYaml records in
// packages/the-storm/plugin/core/src/main/java/com/shepherdjerred/thestorm/core/commands/
// (CommandEntry, CommandUsage, CommandCategory). Unknown keys fail, and the
// optional keys are the same ones the Java builders allow to be left out.

const LABEL = /^(?:[a-z0-9_-]+|\?)$/u;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_GUIDE_LINES = 4;
const MAX_SUMMARY = 100;
const STAFF_CATEGORY = "staff";

const label = z.string().regex(LABEL, "must be a lowercase command label");
const slug = z.string().regex(SLUG, "must be a lowercase slug");
const nonBlank = z.string().refine((value) => value.trim() !== "", {
  message: "must not be blank",
});

const CommandUsageSchema = z.strictObject({
  syntax: z
    .string()
    .refine((value) => value.startsWith("/") && value.trim() === value, {
      message: "syntax must start with / and have no outer spaces",
    }),
  does: nonBlank,
});

/** The label a usage line starts with: `home` for `/home [name]`. */
export function usageLabel(syntax: string): string {
  return (syntax.slice(1).split(" ", 1)[0] ?? "").toLowerCase();
}

const CommandEntrySchema = z
  .strictObject({
    name: label,
    aliases: z.array(label).optional(),
    category: slug,
    page: slug.optional(),
    audience: z.enum(["player", "staff"]),
    summary: nonBlank.pipe(z.string().max(MAX_SUMMARY)),
    usage: z.array(CommandUsageSchema).min(1),
    guide: z.array(nonBlank).max(MAX_GUIDE_LINES).optional(),
  })
  .superRefine((entry, context) => {
    const aliases = entry.aliases ?? [];
    if (
      aliases.includes(entry.name) ||
      new Set(aliases).size !== aliases.length
    )
      context.addIssue({
        code: "custom",
        message: `${entry.name}: aliases must be distinct and differ from name`,
      });
    if ((entry.audience === "player") !== (entry.page !== undefined))
      context.addIssue({
        code: "custom",
        message: `${entry.name}: player commands need a page and staff commands have none`,
      });
    const labels = new Set([entry.name, ...aliases]);
    for (const line of entry.usage) {
      if (!labels.has(usageLabel(line.syntax)))
        context.addIssue({
          code: "custom",
          message: `${entry.name}: usage '${line.syntax}' must start with /${entry.name} or an alias`,
        });
    }
  });

export const CommandFileSchema = z.strictObject({
  commands: z.array(CommandEntrySchema),
});

const CommandCategorySchema = z
  .strictObject({
    id: slug,
    title: nonBlank,
    summary: nonBlank,
    page: slug.optional(),
  })
  .refine(
    (category) =>
      (category.id === STAFF_CATEGORY) === (category.page === undefined),
    {
      message:
        "every category except staff links a docs page, and staff links none",
    },
  );

export const CategoryFileSchema = z.strictObject({
  categories: z.array(CommandCategorySchema).min(1),
});

export { STAFF_CATEGORY };
