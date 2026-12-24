/**
 * Judges what the detectors found against `config/single-owners.json`, the
 * list of copies that may stay for now. An entry allows a number of
 * occurrences in one file, not lines, so an edit elsewhere in the file does
 * not move it, and nothing stores a total that two changes could both edit.
 */

import { z } from "zod";

import { budgetOf } from "../check-directory-file-counts.ts";
import { parseSource } from "./detect.ts";
import type { SingleOwnerRule } from "./rules.ts";

export const LIST_FILE = "config/single-owners.json";
export const WRITE_COMMAND = "bun run check-single-owners --write";

const EntrySchema = z.strictObject({
  rule: z.string().min(1),
  path: z.string().min(1),
  count: z.number().int().positive(),
  reason: z.string().trim().min(20),
});
const ListSchema = z.strictObject({
  version: z.literal(1),
  allow: z.array(EntrySchema),
});
export type AllowedCopies = z.infer<typeof EntrySchema>;

export type OwnerSource = Readonly<{ path: string; text: string }>;
export type Occurrences = Readonly<{
  rule: string;
  path: string;
  lines: readonly number[];
}>;

export function parseList(text: string): AllowedCopies[] {
  return ListSchema.parse(JSON.parse(text)).allow;
}

export function formatList(allow: readonly AllowedCopies[]): string {
  return `${JSON.stringify({ version: 1, allow }, null, 2)}\n`;
}

function keyOf({ rule, path }: { rule: string; path: string }): string {
  return `${rule}: ${path}`;
}

/**
 * Whether a tracked path is judged. `sandbox/` is marked do-not-modify and
 * tests assert against copies on purpose. No other directory is left out.
 */
export function isScanned(path: string): boolean {
  return (
    /\.[cm]?[jt]sx?$/u.test(path) &&
    !/\.d\.[cm]?ts$/u.test(path) &&
    !path.startsWith("sandbox/") &&
    budgetOf(path) === "source"
  );
}

/** Every file with occurrences outside the owner, for every rule. */
export function findOccurrences(
  rules: readonly SingleOwnerRule[],
  source: OwnerSource,
): Occurrences[] {
  const { path, text } = source;
  const applicable = rules.filter(
    (rule) =>
      rule.hint.test(text) &&
      rule.inScope(path) &&
      !rule.ownedBy.some((prefix) => path.startsWith(prefix)),
  );
  if (applicable.length === 0) return [];
  const file = parseSource(path, text);
  return applicable
    .map((rule) => ({ rule: rule.id, path, lines: rule.detect(file) }))
    .filter(({ lines }) => lines.length > 0);
}

function shapeViolations(
  rules: readonly SingleOwnerRule[],
  allow: readonly AllowedCopies[],
): string[] {
  const violations: string[] = [];
  let previous: string | undefined;
  for (const entry of allow) {
    const key = keyOf(entry);
    if (!rules.some(({ id }) => id === entry.rule)) {
      violations.push(`${key}: "${entry.rule}" is not a rule.`);
    }
    if (previous === key) {
      violations.push(`${key} is listed twice.`);
    } else if (previous !== undefined && key < previous) {
      violations.push(
        `${key} is out of order; sort by rule, then path (${WRITE_COMMAND}).`,
      );
    }
    previous = key;
  }
  return violations;
}

function countViolations(
  rules: readonly SingleOwnerRule[],
  found: readonly Occurrences[],
  allow: readonly AllowedCopies[],
): string[] {
  const allowed = new Map(allow.map((entry) => [keyOf(entry), entry.count]));
  const counted = new Map(
    found.map((entry) => [keyOf(entry), entry.lines.length]),
  );
  const over = found.flatMap((entry) => {
    const rule = rules.find(({ id }) => id === entry.rule);
    const limit = allowed.get(keyOf(entry)) ?? 0;
    if (rule === undefined || entry.lines.length <= limit) return [];
    return [
      `${keyOf(entry)} has ${String(entry.lines.length)} occurrence(s) (line ${entry.lines.join(", ")}), ${String(limit)} allowed.
    ${rule.description}
    ${rule.fix}, or, if this copy is needed, add an entry with a reason to ${LIST_FILE}. The reviewer reads that diff.`,
    ];
  });
  const stale = allow.flatMap((entry) => {
    const count = counted.get(keyOf(entry)) ?? 0;
    return count >= entry.count
      ? []
      : [
          `${keyOf(entry)} has ${String(count)} occurrence(s), ${String(entry.count)} allowed. The list only shrinks: lower "count" or delete the entry (${WRITE_COMMAND}).`,
        ];
  });
  return [...over, ...stale];
}

/**
 * New or raised entries that reuse a reason the change base already had, such
 * as the one shared by the starting list. A new copy has to be argued for.
 */
function growthViolations(
  allow: readonly AllowedCopies[],
  base: readonly AllowedCopies[] | undefined,
): string[] {
  if (base === undefined) return [];
  const atBase = new Map(base.map((entry) => [keyOf(entry), entry.count]));
  return allow
    .filter(
      (entry) =>
        entry.count > (atBase.get(keyOf(entry)) ?? 0) &&
        base.some(
          ({ rule, reason }) =>
            rule === entry.rule && reason.trim() === entry.reason.trim(),
        ),
    )
    .map(
      (entry) =>
        `${keyOf(entry)} is new or allows more than before, with a reason copied from an earlier entry. Say why this copy is needed.`,
    );
}

/**
 * Every violation. `base` is the list at the change base, undefined only for
 * the change that adds the list.
 */
export function evaluate(
  input: Readonly<{
    rules: readonly SingleOwnerRule[];
    found: readonly Occurrences[];
    allow: readonly AllowedCopies[];
    base: readonly AllowedCopies[] | undefined;
  }>,
): string[] {
  const { rules, found, allow, base } = input;
  return [
    ...shapeViolations(rules, allow),
    ...countViolations(rules, found, allow),
    ...growthViolations(allow, base),
  ];
}

/**
 * The list sorted, with counts lowered to what is left and finished entries
 * removed. It never adds or raises one: that takes a reason, written by hand.
 */
export function shrinkList(
  allow: readonly AllowedCopies[],
  found: readonly Occurrences[],
): AllowedCopies[] {
  const counted = new Map(
    found.map((entry) => [keyOf(entry), entry.lines.length]),
  );
  return allow
    .map((entry) => ({
      ...entry,
      count: Math.min(entry.count, counted.get(keyOf(entry)) ?? 0),
    }))
    .filter(({ count }) => count > 0)
    .toSorted((left, right) => (keyOf(left) < keyOf(right) ? -1 : 1));
}
