/**
 * The exemptions file and the comparison against it.
 *
 * `exemptions.json` holds two lists. `exemptions` are permanent: a glob, the
 * aspect it covers and why no tool should read those files (binary assets,
 * generated data, checksummed migrations). `gaps` is the shrinking allowlist:
 * today's holes by file type and aspect, each naming the slice that closes it.
 *
 * The check runs in report mode, and a gap is counted only where a
 * contributor can act on it. When a tool exists for the type and aspect
 * (`isTooled` in `owners.ts`, read from `TOOLS`) but does not reach a file,
 * the entry counts files per workspace: a count that grew fails, and so does
 * one that fell until `--shrink` lowers it. When no tool exists anywhere for
 * the pair (SQL lint, YAML lint, PHP lint), every new migration or YAML file would
 * otherwise fail CI with nothing to fix, so the entry records no counts and
 * the report prints the total. A hole that no entry covers fails, and so does
 * an entry with no hole left or an exemption that matches nothing any more.
 */

import { z } from "zod";
import {
  FILE_TYPES,
  type FileType,
} from "../../tools/quality-ratchet-files.ts";
import { type Aspect, isTooled } from "./owners.ts";

const ExemptionSchema = z
  .object({
    pattern: z.string().min(1),
    aspect: z.enum(["both", "format", "lint"]),
    reason: z.string().min(1),
  })
  .strict();

/**
 * One file type's holes for one aspect: the slice that closes them and, when
 * a tool exists for the pair, a count per group.
 */
const GapSchema = z
  .object({
    closes: z.string().min(1),
    files: z.record(z.string(), z.number().int().positive()).optional(),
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
  /** Holes of pairs no tool exists for, by `type|aspect`; listed, not counted. */
  readonly uncounted: ReadonlyMap<string, number>;
  readonly errors: readonly string[];
};

/** Whether any tool exists for a file type and aspect. */
export type Tooled = (type: FileType, aspect: Aspect) => boolean;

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
    for (const [group, files] of Object.entries(gap.files ?? {})) {
      listed.set(`${typeAspect}|${group}`, files);
    }
  }
  return listed;
}

function pairOf(type: FileType, aspect: Aspect): string {
  return `${type}|${aspect}`;
}

/** Splits a `type|aspect` gap key; the schema guarantees its shape. */
function parsePair(typeAspect: string): { type: FileType; aspect: Aspect } {
  const [type, aspect] = typeAspect.split("|");
  return z
    .object({ type: z.enum(FILE_TYPES), aspect: z.enum(["format", "lint"]) })
    .parse({ type, aspect });
}

/** Errors for gap entries whose shape does not match whether a tool exists. */
function entryErrors(
  allowlist: ExemptionsFile,
  holePairs: ReadonlySet<string>,
  tooled: Tooled,
): string[] {
  const errors: string[] = [];
  for (const [typeAspect, gap] of Object.entries(allowlist.gaps)) {
    const { type, aspect } = parsePair(typeAspect);
    if (!holePairs.has(typeAspect)) {
      errors.push(
        `${typeAspect}: no hole remains; remove the entry (bun run check-language-coverage --shrink)`,
      );
    } else if (tooled(type, aspect) && gap.files === undefined) {
      errors.push(
        `${typeAspect}: a ${aspect} tool for ${type} exists now, so its holes are counted per workspace; record them (bun run check-language-coverage --shrink)`,
      );
    } else if (!tooled(type, aspect) && gap.files !== undefined) {
      errors.push(
        `${typeAspect}: no ${aspect} tool for ${type} exists, so its holes are not counted; drop "files" (bun run check-language-coverage --shrink)`,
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
  tooled: Tooled = isTooled,
): Evaluation {
  const { holes, exempted } = collectHoles(files, allowlist);
  const errors = duplicateExemptions(allowlist);
  const gaps = listedGaps(allowlist);
  const uncounted = new Map<string, number>();
  const holePairs = new Set<string>();
  for (const [key, { hole, paths }] of holes) {
    if (hole.type === undefined) {
      errors.push(
        `${paths.length.toString()} file(s) in ${hole.group} have no file type, so no ${hole.aspect} tool, and no exemption:${sample(paths)}`,
      );
      continue;
    }
    const pair = pairOf(hole.type, hole.aspect);
    holePairs.add(pair);
    const entry = allowlist.gaps[pair];
    if (entry !== undefined && !tooled(hole.type, hole.aspect)) {
      uncounted.set(pair, (uncounted.get(pair) ?? 0) + paths.length);
      continue;
    }
    // A tool landed for an uncounted pair: entryErrors asks for its counts.
    if (entry !== undefined && entry.files === undefined) continue;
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
  errors.push(...entryErrors(allowlist, holePairs, tooled));
  allowlist.exemptions.forEach((entry, index) => {
    if (!exempted.has(index)) {
      errors.push(
        `exemption "${entry.pattern}" (${entry.aspect}) matches no file that lacks a tool; remove it`,
      );
    }
  });
  return { holes, exempted, uncounted, errors };
}

/**
 * The allowlist with every count lowered to what remains, never raising one.
 * Entries with no hole left go; a pair with no tool drops its counts, and a
 * pair whose tool just landed records today's counts as its baseline.
 */
export function shrink(
  allowlist: ExemptionsFile,
  evaluation: Evaluation,
  tooled: Tooled = isTooled,
): ExemptionsFile {
  const remaining = (typeAspect: string, group: string): number =>
    evaluation.holes.get(`${typeAspect}|${group}`)?.paths.length ?? 0;
  const gaps = Object.entries(allowlist.gaps).flatMap(([typeAspect, gap]) => {
    const groups = [...evaluation.holes.values()]
      .filter(
        ({ hole }) =>
          hole.type !== undefined &&
          pairOf(hole.type, hole.aspect) === typeAspect,
      )
      .map(({ hole }) => hole.group);
    if (groups.length === 0) return [];
    const { type, aspect } = parsePair(typeAspect);
    if (!tooled(type, aspect)) {
      return [[typeAspect, { closes: gap.closes }] as const];
    }
    const counts =
      gap.files === undefined
        ? groups
            .toSorted((a, b) => a.localeCompare(b))
            .map((group) => [group, remaining(typeAspect, group)] as const)
        : Object.entries(gap.files).flatMap(([group, count]) => {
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
