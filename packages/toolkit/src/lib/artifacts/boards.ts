import path from "node:path";

const UPPERCASE_ACRONYMS = new Set([
  "pr",
  "ui",
  "ux",
  "ci",
  "tsmc",
  "ssd",
  "sql",
  "api",
  "url",
  "pdf",
  "html",
  "css",
  "k8s",
  "dns",
  "tls",
  "ai",
  "mcp",
  "cli",
  "tui",
  "e2e",
]);

/** A valid board slug (`[a-z0-9][a-z0-9-]{0,62}`) from free text. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 63)
    .replaceAll(/-+$/gu, "");
  return slug === "" ? "artifact" : slug;
}

/**
 * Turns a slug like `pr-orphan-ownership-plan` into `PR Orphan Ownership Plan`,
 * preserving known uppercase acronyms.
 */
export function humanizeSlug(slug: string): string {
  const words = slug
    .trim()
    .split(/[-_\s]+/u)
    .filter((word) => word.length > 0);
  if (words.length === 0) return slug;
  return words
    .map((word) => {
      const lower = word.toLowerCase();
      if (UPPERCASE_ACRONYMS.has(lower)) return lower.toUpperCase();
      return `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}`;
    })
    .join(" ");
}

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

/** `yyyy-mm-dd` in local time. */
export function localDate(now: Date): string {
  return `${String(now.getFullYear())}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
}

/**
 * The board an explicit or implicit target names. Several paths share
 * `<repo-or-dir>-<date>`; a single artifact gets a board named after it.
 */
export function boardSlugFor(options: {
  board: string | undefined;
  pathCount: number;
  firstTitle: string;
  worktree: string;
  now: Date;
}): string {
  if (options.board !== undefined) return options.board;
  return options.pathCount > 1
    ? slugify(`${path.basename(options.worktree)}-${localDate(options.now)}`)
    : slugify(options.firstTitle);
}
