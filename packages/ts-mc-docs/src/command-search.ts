/**
 * Ranks catalog commands against a typed query for /commands/all/.
 *
 * Each whitespace-separated term must match the command somewhere. A term
 * scores best as an exact name or alias, then as a prefix, then as a
 * substring, then (names and aliases only) as an in-order subsequence such
 * as `sthome` for `sethome`. Usage syntax, the summary and usage descriptions
 * match by substring only, so short terms do not scatter across prose.
 */

import { z } from "astro/zod";

export type SearchableCommand = {
  name: string;
  aliases: readonly string[];
  summary: string;
  usage: readonly { syntax: string; does: string }[];
};

export type IndexedCommand = SearchableCommand & {
  id: string;
};

export type RankedCommand<T extends SearchableCommand> = {
  command: T;
  score: number;
};

// An exact alias must outscore a prefix match on a primary name.
const EXACT = 1200;
const PREFIX = 800;
const SUBSTRING = 500;
const WORD_START_BONUS = 150;
// A scattered match ranks below any whole-substring match in any field.
const SUBSEQUENCE = 100;

const NAME_WEIGHT = 4;
const ALIAS_WEIGHT = 3;
const SYNTAX_WEIGHT = 2;
const TEXT_WEIGHT = 1;

/** Lowercases a query and splits it into terms, dropping leading slashes. */
export function queryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/u)
    .map((term) => term.replace(/^\/+/u, ""))
    .filter((term) => term !== "");
}

function isWordStart(text: string, index: number): boolean {
  return index === 0 || !/[a-z0-9]/u.test(text.charAt(index - 1));
}

/** Exact, prefix or substring match of `term` in `text`, or 0. */
function substringScore(term: string, text: string): number {
  if (text === term) return EXACT;
  if (text.startsWith(term)) return PREFIX - (text.length - term.length);
  let best = 0;
  for (
    let index = text.indexOf(term);
    index !== -1;
    index = text.indexOf(term, index + 1)
  ) {
    const score =
      SUBSTRING -
      Math.min(index, 100) +
      (isWordStart(text, index) ? WORD_START_BONUS : 0);
    best = Math.max(best, score);
  }
  return best;
}

/** In-order subsequence match, rewarding runs of adjacent letters, or 0. */
function subsequenceScore(term: string, text: string): number {
  let position = 0;
  let run = 0;
  let score = SUBSEQUENCE;
  for (const char of term) {
    const found = text.indexOf(char, position);
    if (found === -1) return 0;
    const gap = found - position;
    run = gap === 0 && position > 0 ? run + 1 : 0;
    score += run * 10 - gap * 5;
    position = found + 1;
  }
  return Math.min(Math.max(score, 1), SUBSEQUENCE);
}

function termScore(term: string, command: SearchableCommand): number {
  const labels = [command.name, ...command.aliases];
  let best = Math.max(
    NAME_WEIGHT * substringScore(term, command.name),
    ...labels.map((label) => subsequenceScore(term, label)),
  );
  for (const alias of command.aliases)
    best = Math.max(best, ALIAS_WEIGHT * substringScore(term, alias));
  for (const line of command.usage) {
    best = Math.max(
      best,
      SYNTAX_WEIGHT * substringScore(term, line.syntax.slice(1).toLowerCase()),
      TEXT_WEIGHT * substringScore(term, line.does.toLowerCase()),
    );
  }
  return Math.max(
    best,
    TEXT_WEIGHT * substringScore(term, command.summary.toLowerCase()),
  );
}

/** Scores one command, or returns 0 when any term fails to match. */
export function scoreCommand(
  terms: readonly string[],
  command: SearchableCommand,
): number {
  let total = 0;
  for (const term of terms) {
    const score = termScore(term, command);
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

/** The commands matching every term, best first, ties broken by name. */
export function rankCommands<T extends SearchableCommand>(
  query: string,
  commands: readonly T[],
): RankedCommand<T>[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  return commands
    .map((command) => ({ command, score: scoreCommand(terms, command) }))
    .filter((ranked) => ranked.score > 0)
    .toSorted(
      (a, b) =>
        b.score - a.score || a.command.name.localeCompare(b.command.name),
    );
}

const IndexedCommandSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()),
  summary: z.string(),
  usage: z.array(z.strictObject({ syntax: z.string(), does: z.string() })),
});

const IndexedCommandsSchema = z.array(IndexedCommandSchema);

export function parseIndexedCommands(json: string): IndexedCommand[] {
  return IndexedCommandsSchema.parse(JSON.parse(json));
}
