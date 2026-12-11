import { getCollection } from "astro:content";
import { z } from "astro/zod";
import {
  CategoryFileSchema,
  CommandFileSchema,
  STAFF_CATEGORY,
} from "./command-schema.ts";

export interface CatalogUsage {
  syntax: string;
  does: string;
}

export interface CatalogCommand {
  name: string;
  aliases: readonly string[];
  category: string;
  page: string;
  summary: string;
  usage: readonly CatalogUsage[];
}

export interface CatalogCategory {
  id: string;
  title: string;
  summary: string;
  page: string;
  commands: readonly CatalogCommand[];
}

export interface CatalogPage {
  slug: string;
  title: string;
}

export interface CommandCatalog {
  /** Player categories in /help order, each with its commands by name. */
  categories: readonly CatalogCategory[];
  /** Every player command, in catalog order. */
  commands: readonly CatalogCommand[];
  /** The commands/<slug> docs page for each slug a command or category names. */
  pages: ReadonlyMap<string, CatalogPage>;
}

const COMMAND_PAGE_PREFIX = "commands/";

/** The docs URL of a command's row on its topic page. */
export function commandTopicHref(command: CatalogCommand): string {
  return `/commands/${command.page}/#${commandAnchor(command.name)}`;
}

export function commandAnchor(name: string): string {
  return `cmd-${name}`;
}

let cached: Promise<CommandCatalog> | undefined;

/**
 * Loads the player half of the plugin's command catalog and fails the build
 * when it names a category or docs page that does not exist, or when two
 * commands claim the same label. Staff commands never reach the docs site.
 */
export function loadCommandCatalog(): Promise<CommandCatalog> {
  cached ??= buildCatalog();
  return cached;
}

async function buildCatalog(): Promise<CommandCatalog> {
  // Parse instead of trusting generated collection types, which a standalone
  // tsc run (before astro sync) does not have; see storm-llms.ts.
  const [rawFiles, rawCategories, rawDocs]: unknown[] = await Promise.all([
    getCollection("commands"),
    getCollection("commandCategories"),
    getCollection("docs"),
  ]);
  const files = z
    .array(z.object({ id: z.string(), data: CommandFileSchema }))
    .parse(rawFiles);
  const categoryFiles = z
    .array(z.object({ id: z.string(), data: CategoryFileSchema }))
    .parse(rawCategories);
  const docs = z
    .array(z.object({ id: z.string(), data: z.object({ title: z.string() }) }))
    .parse(rawDocs);
  const categoryFile = categoryFiles[0];
  if (categoryFiles.length !== 1 || categoryFile === undefined)
    throw new Error(
      `Expected one command categories file, found ${categoryFiles.length.toString()}`,
    );

  const pages = new Map<string, CatalogPage>();
  for (const doc of docs) {
    if (doc.id.startsWith(COMMAND_PAGE_PREFIX))
      pages.set(doc.id.slice(COMMAND_PAGE_PREFIX.length), {
        slug: doc.id.slice(COMMAND_PAGE_PREFIX.length),
        title: doc.data.title,
      });
  }
  const requirePage = (slug: string, owner: string): void => {
    if (!pages.has(slug))
      throw new Error(
        `${owner} names docs page commands/${slug}, but src/content/docs/commands/${slug}.mdx does not exist`,
      );
  };

  const categoryIds = new Set(categoryFile.data.categories.map((c) => c.id));
  const labels = new Map<string, string>();
  const commands: CatalogCommand[] = [];
  // Module files by name, entries in each file's own order: topic pages keep
  // the order a module lists its commands in.
  for (const file of files.toSorted((a, b) => a.id.localeCompare(b.id))) {
    for (const entry of file.data.commands) {
      for (const commandLabel of [entry.name, ...(entry.aliases ?? [])]) {
        const owner = labels.get(commandLabel);
        if (owner !== undefined)
          throw new Error(
            `Command label /${commandLabel} is claimed by both ${owner} and ${file.id}`,
          );
        labels.set(commandLabel, file.id);
      }
      if (!categoryIds.has(entry.category))
        throw new Error(
          `${file.id}: /${entry.name} names unknown category '${entry.category}'`,
        );
      if (entry.audience !== "player") continue;
      if (entry.category === STAFF_CATEGORY)
        throw new Error(
          `${file.id}: player command /${entry.name} is in the staff category`,
        );
      if (entry.page === undefined)
        throw new Error(
          `${file.id}: player command /${entry.name} has no page`,
        );
      requirePage(entry.page, `${file.id}: /${entry.name}`);
      commands.push({
        name: entry.name,
        aliases: entry.aliases ?? [],
        category: entry.category,
        page: entry.page,
        summary: entry.summary,
        usage: entry.usage,
      });
    }
  }

  const categories: CatalogCategory[] = [];
  for (const category of categoryFile.data.categories) {
    if (category.page === undefined) continue;
    requirePage(category.page, `Category ${category.id}`);
    categories.push({
      id: category.id,
      title: category.title,
      summary: category.summary,
      page: category.page,
      commands: commands
        .filter((command) => command.category === category.id)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    });
  }
  return { categories, commands, pages };
}

/** The player commands documented on one commands/<page> topic page. */
export function commandsOnPage(
  catalog: CommandCatalog,
  page: string,
): readonly CatalogCommand[] {
  if (!catalog.pages.has(page))
    throw new Error(`No docs page commands/${page}`);
  const onPage = catalog.commands.filter((command) => command.page === page);
  if (onPage.length === 0)
    throw new Error(`The command catalog has no player commands for ${page}`);
  return onPage;
}

const COMMAND_LIST = /<CommandList\s+page="([a-z0-9-]+)"\s*\/>/gu;
const MDX_IMPORT = /^import\s.+\sfrom\s.+;\n/gmu;

/**
 * Rewrites an MDX body for the Markdown and llms.txt mirrors: drops imports
 * and replaces each <CommandList page="..."/> with its commands as a table.
 */
export function expandCommandLists(
  body: string,
  catalog: CommandCatalog,
): string {
  const expanded = body
    .replace(MDX_IMPORT, "")
    .replace(COMMAND_LIST, (_match, page: string) =>
      commandMarkdownTable(commandsOnPage(catalog, page)),
    );
  if (expanded.includes("<CommandList"))
    throw new Error(
      'Write each command list as <CommandList page="<slug>" /> so the Markdown mirror can expand it',
    );
  return expanded;
}

function commandMarkdownTable(commands: readonly CatalogCommand[]): string {
  const cell = (text: string): string => text.replaceAll("|", "\\|");
  const rows = ["| Command | What it does |", "| --- | --- |"];
  for (const command of commands) {
    const aliases =
      command.aliases.length === 0
        ? ""
        : ` (${command.aliases.map((alias) => `\`/${alias}\``).join(", ")})`;
    rows.push(
      `| **\`/${command.name}\`**${cell(aliases)} | ${cell(command.summary)} |`,
    );
    for (const line of command.usage)
      rows.push(`| \`${cell(line.syntax)}\` | ${cell(line.does)} |`);
  }
  return rows.join("\n");
}
