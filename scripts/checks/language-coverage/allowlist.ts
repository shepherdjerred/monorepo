/**
 * The exemptions file and the comparison against it.
 *
 * `exemptions.json` holds two lists. `exemptions` are permanent: a glob, the
 * aspect it covers and why no tool should read those files (binary assets,
 * generated data, checksummed migrations). `gaps` is the shrinking allowlist:
 * today's holes by file type and aspect, each naming the slice that closes it.
 *
 * The check runs in enforce mode: every gap — whether a tool exists for the
 * type and aspect or not — is counted per workspace and only shrinks. A count
 * that grew fails, and so does one that fell until `--shrink` lowers it. A
 * hole in a workspace not listed in `files`, a file with no type and no
 * exemption, a gap entry with no hole left, or an exemption that matches
 * nothing any more all fail.
 */

import { z } from "zod";
import {
  FILE_TYPES,
  type FileType,
} from "../../tools/quality-ratchet-files.ts";
import type { Aspect } from "./owners.ts";

const ExemptionSchema = z
  .object({
    pattern: z.string().min(1),
    aspect: z.enum(["both", "format", "lint"]),
    reason: z.string().min(1),
  })
  .strict();

/**
 * One file type's holes for one aspect: the slice that closes them and a
 * shrink-only count per group.
 */
const GapSchema = z
  .object({
    closes: z.string().min(1),
    files: z.record(z.string(), z.number().int().positive()),
  })
  .strict();

const GAP_KEY = new RegExp(
  `^(?:${FILE_TYPES.join("|")})\\|(?:format|lint)$`,
  "u",
);

export const ExemptionsFileSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    exemptions: z.array(ExemptionSchema),
    /** Keyed `type|aspect`, for example `css|lint`. */
    gaps: z.record(z.string().regex(GAP_KEY), GapSchema),
  })
  .strict();

export type ExemptionsFile = z.infer<typeof ExemptionsFileSchema>;

export type ClassifiedFile = {
  readonly path: string;
  readonly type: FileType | undefined;
  readonly group: string;
  readonly tools: Readonly<Record<Aspect, readonly string[]>>;
};

export type Hole = {
  readonly type: FileType | undefined;
  readonly aspect: Aspect;
  readonly group: string;
};

export type Evaluation = {
  /** Holes by `type|aspect|group`, with their files. */
  readonly holes: ReadonlyMap<
    string,
    { readonly hole: Hole; readonly paths: string[] }
  >;
  /** Files covered by an exemption, by exemption index and aspect. */
  readonly exempted: ReadonlyMap<number, number>;
  readonly errors: readonly string[];
};

export const ASPECTS: readonly Aspect[] = ["format", "lint"];

export function holeKey(hole: Hole): string {
  return `${hole.type ?? "(no type)"}|${hole.aspect}|${hole.group}`;
}

const SAMPLE = 10;

function sample(paths: readonly string[]): string {
  const shown = paths
    .slice(0, SAMPLE)
    .map((path) => `\n    ${path}`)
    .join("");
  return paths.length > SAMPLE
    ? `${shown}\n    ... ${(paths.length - SAMPLE).toString()} more`
    : shown;
}

function collectHoles(
  files: readonly ClassifiedFile[],
  allowlist: ExemptionsFile,
): Pick<Evaluation, "holes" | "exempted"> {
  const globs = allowlist.exemptions.map(
    (entry) => new Bun.Glob(entry.pattern),
  );
  const exempted = new Map<number, number>();
  const holes = new Map<string, { hole: Hole; paths: string[] }>();
  for (const file of files) {
    for (const aspect of ASPECTS) {
      if (file.tools[aspect].length > 0) continue;
      const index = allowlist.exemptions.findIndex(
        (entry, position) =>
          (entry.aspect === "both" || entry.aspect === aspect) &&
          globs[position]?.match(file.path) === true,
      );
      if (index !== -1) {
        exempted.set(index, (exempted.get(index) ?? 0) + 1);
        continue;
      }
      const hole = { type: file.type, aspect, group: file.group };
      const key = holeKey(hole);
      const entry = holes.get(key) ?? { hole, paths: [] };
      entry.paths.push(file.path);
      holes.set(key, entry);
    }
  }
  return { holes, exempted };
}

function duplicateExemptions(allowlist: ExemptionsFile): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of allowlist.exemptions) {
    const key = `${entry.pattern}|${entry.aspect}`;
    if (seen.has(key)) errors.push(`duplicate exemption: ${key}`);
    seen.add(key);
  }
  return errors;
}

/** Every counted group, keyed like a hole. */
function listedGaps(allowlist: ExemptionsFile): Map<string, number> {
  const listed = new Map<string, number>();
  for (const [typeAspect, gap] of Object.entries(allowlist.gaps)) {
    for (const [group, files] of Object.entries(gap.files)) {
      listed.set(`${typeAspect}|${group}`, files);
    }
  }
  return listed;
}

function pairOf(type: FileType, aspect: Aspect): string {
  return `${type}|${aspect}`;
}

/** Errors for gap entries whose holes have all been closed. */
function entryErrors(
  allowlist: ExemptionsFile,
  holePairs: ReadonlySet<string>,
): string[] {
  const errors: string[] = [];
  for (const typeAspect of Object.keys(allowlist.gaps)) {
    if (!holePairs.has(typeAspect)) {
      errors.push(
        `${typeAspect}: no hole remains; remove the entry (bun run check-language-coverage --shrink)`,
      );
    }
  }
  return errors;
}

/** The error, if any, for one counted group: unlisted, grown or fallen. */
function countedGroupError(
  key: string,
  hole: Hole & { readonly type: FileType },
  paths: readonly string[],
  gap: number | undefined,
): string | undefined {
  if (gap === undefined) {
    return `${paths.length.toString()} ${hole.type} file(s) in ${hole.group} have no ${hole.aspect} tool and no exemption:${sample(paths)}`;
  }
  if (paths.length > gap) {
    return `${key}: ${paths.length.toString()} files have no ${hole.aspect} tool; the allowlist records ${gap.toString()} (it only shrinks):${sample(paths)}`;
  }
  if (paths.length < gap) {
    return `${key}: ${paths.length.toString()} files remain; lower the allowlist from ${gap.toString()} (bun run check-language-coverage --shrink)`;
  }
  return undefined;
}

export function evaluate(
  files: readonly ClassifiedFile[],
  allowlist: ExemptionsFile,
): Evaluation {
  const { holes, exempted } = collectHoles(files, allowlist);
  const errors = duplicateExemptions(allowlist);
  const gaps = listedGaps(allowlist);
  const holePairs = new Set<string>();
  for (const [key, { hole, paths }] of holes) {
    if (hole.type === undefined) {
      errors.push(
        `${paths.length.toString()} file(s) in ${hole.group} have no file type, so no ${hole.aspect} tool, and no exemption:${sample(paths)}`,
      );
      continue;
    }
    holePairs.add(pairOf(hole.type, hole.aspect));
    const error = countedGroupError(
      key,
      { ...hole, type: hole.type },
      paths,
      gaps.get(key),
    );
    if (error !== undefined) errors.push(error);
  }
  for (const key of gaps.keys()) {
    const pair = key.split("|").slice(0, 2).join("|");
    if (!holes.has(key) && holePairs.has(pair)) {
      errors.push(
        `${key}: no hole remains; remove the entry (bun run check-language-coverage --shrink)`,
      );
    }
  }
  errors.push(...entryErrors(allowlist, holePairs));
  allowlist.exemptions.forEach((entry, index) => {
    if (!exempted.has(index)) {
      errors.push(
        `exemption "${entry.pattern}" (${entry.aspect}) matches no file that lacks a tool; remove it`,
      );
    }
  });
  return { holes, exempted, errors };
}

/**
 * The allowlist with every count lowered to what remains, never raising one.
 * Entries and groups with no hole left are removed.
 */
export function shrink(
  allowlist: ExemptionsFile,
  evaluation: Evaluation,
): ExemptionsFile {
  const remaining = (typeAspect: string, group: string): number =>
    evaluation.holes.get(`${typeAspect}|${group}`)?.paths.length ?? 0;
  const gaps = Object.entries(allowlist.gaps).flatMap(([typeAspect, gap]) => {
    const counts = Object.entries(gap.files).flatMap(([group, count]) => {
      const left = remaining(typeAspect, group);
      return left === 0 ? [] : [[group, Math.min(count, left)] as const];
    });
    return counts.length === 0
      ? []
      : [
          [
            typeAspect,
            {
              closes: gap.closes,
              files: Object.fromEntries(counts),
            },
          ] as const,
        ];
  });
  return { ...allowlist, gaps: Object.fromEntries(gaps) };
}
