/**
 * Compares the computed config-suppression snapshot with the reviewed one in
 * `.quality-baseline.json`. Equality is exact both ways, every entry needs a
 * reason (or a reference to the one its config states), and only a relaxation
 * that predates the change may be `legacy: unreviewed`. No total is stored:
 * two changes that each remove entries would both be right about their own
 * total and wrong about the combined one.
 */

import { z } from "zod";

export const BASELINE_FILE = ".quality-baseline.json";
export const SNAPSHOT_KEY = "config-suppressions";
/** The reason every entry recorded before the snapshot existed starts with. */
export const LEGACY_REASON = "legacy: unreviewed";
/** The reason `--update` writes; it fails until a person replaces it. */
export const TODO_REASON = "TODO: reason";
/** For an entry whose config states its reason; the text is not copied. */
export const STATED_REASON = "stated in the config";

/** config path -> its relaxations, sorted */
export type Snapshot = ReadonlyMap<string, readonly string[]>;
/** config path -> entry -> the reason the config states */
export type Stated = ReadonlyMap<string, ReadonlyMap<string, string>>;
/** config path -> entry -> reason */
export type Recorded = Record<string, Record<string, string>>;

const SectionSchema = z.looseObject({
  [SNAPSHOT_KEY]: z.record(z.string(), z.record(z.string(), z.string())),
});

export function parseSection(text: string): Recorded {
  return SectionSchema.parse(JSON.parse(text))[SNAPSHOT_KEY];
}

const BaseSectionSchema = z.looseObject({
  [SNAPSHOT_KEY]: z
    .record(z.string(), z.record(z.string(), z.string()))
    .optional(),
});

/** The section as a merge base recorded it; empty when it predates it. */
export function parseBaseRecorded(text: string | undefined): Recorded {
  if (text === undefined) return {};
  return BaseSectionSchema.parse(JSON.parse(text))[SNAPSHOT_KEY] ?? {};
}

export function unreviewedCount(recorded: Recorded): number {
  return Object.values(recorded)
    .flatMap((entries) => Object.values(entries))
    .filter((reason) => reason === LEGACY_REASON).length;
}

function needsReason(reason: string): boolean {
  const trimmed = reason.trim();
  return trimmed === "" || trimmed.toUpperCase().startsWith("TODO");
}

/** Why one computed entry's record fails, if it does. */
function entryFailure(
  config: string,
  entry: string,
  reason: string | undefined,
  stated: Stated,
): string | undefined {
  if (reason === undefined) {
    return `new config-level suppression in ${config}: "${entry}". Remove it, or add it to "${SNAPSHOT_KEY}" in ${BASELINE_FILE} with a reason.`;
  }
  if (reason === STATED_REASON) {
    return stated.get(config)?.get(entry) === undefined
      ? `${config}: "${entry}" is recorded as "${STATED_REASON}" but ${config} states no reason for it; state one there or record it in ${BASELINE_FILE}.`
      : undefined;
  }
  return needsReason(reason)
    ? `${config}: "${entry}" needs a one-line reason in ${BASELINE_FILE} (found "${reason}").`
    : undefined;
}

/** Every way the snapshot and the recorded section disagree. */
export function judgeSnapshot(
  snapshot: Snapshot,
  recorded: Recorded,
  stated: Stated = new Map(),
): string[] {
  const failures: string[] = [];
  for (const [config, entries] of snapshot) {
    const reasons = recorded[config] ?? {};
    for (const entry of entries) {
      const failure = entryFailure(config, entry, reasons[entry], stated);
      if (failure !== undefined) failures.push(failure);
    }
  }
  for (const [config, reasons] of Object.entries(recorded)) {
    const entries = new Set(snapshot.get(config));
    if (Object.keys(reasons).length === 0) {
      failures.push(
        `${config} has an empty "${SNAPSHOT_KEY}" entry; remove it from ${BASELINE_FILE}.`,
      );
    }
    for (const entry of Object.keys(reasons)) {
      if (!entries.has(entry)) {
        failures.push(
          `${config} no longer has "${entry}"; remove it from ${BASELINE_FILE}.`,
        );
      }
    }
  }
  return failures;
}

/**
 * An entry may be `legacy: unreviewed` only when the merge base recorded it as
 * legacy, or, for a config the base recorded nothing for, when the relaxation
 * was already there (`existedAtBase`, the bootstrap of a newly snapshotted
 * tool). A config the base did record was reviewed entry by entry, so an entry
 * that is new in it needs a reason even if the config did not change: a
 * collector that renames its entries must not turn reviewed ones into legacy.
 */
export function legacyFailures(
  recorded: Recorded,
  baseRecorded: Recorded,
  existedAtBase: (config: string, entry: string) => boolean,
): string[] {
  const failures: string[] = [];
  for (const [config, reasons] of Object.entries(recorded)) {
    for (const [entry, reason] of Object.entries(reasons)) {
      if (reason !== LEGACY_REASON) continue;
      const baseReasons = baseRecorded[config];
      const baseReason = baseReasons?.[entry];
      if (baseReason === LEGACY_REASON) continue;
      if (baseReason !== undefined) {
        failures.push(
          `${config}: "${entry}" had the reason "${baseReason}" at the merge base; restore it instead of "${LEGACY_REASON}".`,
        );
      } else if (baseReasons !== undefined || !existedAtBase(config, entry)) {
        failures.push(
          `${config}: "${entry}" is new since the merge base; it needs a real reason, not "${LEGACY_REASON}".`,
        );
      }
    }
  }
  return failures;
}

/** Legacy entries of the configs the merge base recorded nothing for. */
export function legacyCandidates(
  recorded: Recorded,
  baseRecorded: Recorded,
): Map<string, string[]> {
  const candidates = new Map<string, string[]>();
  for (const [config, reasons] of Object.entries(recorded)) {
    if (baseRecorded[config] !== undefined) continue;
    const entries = Object.entries(reasons)
      .filter(([, reason]) => reason === LEGACY_REASON)
      .map(([entry]) => entry);
    if (entries.length > 0) candidates.set(config, entries);
  }
  return candidates;
}

/** Sort order that does not depend on the host's collation. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The section rewritten to the snapshot: existing reasons kept, vanished
 * entries dropped, and new entries given `TODO_REASON` (which still fails) or
 * a reference to the reason their config states, never `LEGACY_REASON`.
 */
export function updateSection(
  snapshot: Snapshot,
  recorded: Recorded,
  stated: Stated = new Map(),
): Recorded {
  const updated: Recorded = {};
  for (const config of [...snapshot.keys()].sort(byCodePoint)) {
    const entries = [...(snapshot.get(config) ?? [])].sort(byCodePoint);
    if (entries.length === 0) continue;
    const reasons = recorded[config] ?? {};
    const statedHere = stated.get(config);
    updated[config] = Object.fromEntries(
      entries.map((entry) => [
        entry,
        reasons[entry] ??
          (statedHere?.has(entry) === true ? STATED_REASON : TODO_REASON),
      ]),
    );
  }
  return updated;
}

/** The baseline file's text with only this section replaced. */
export function writeSection(text: string, recorded: Recorded): string {
  const baseline = z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  baseline[SNAPSHOT_KEY] = recorded;
  return `${JSON.stringify(baseline, null, 2)}\n`;
}
