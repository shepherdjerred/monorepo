/**
 * Compares the computed config-suppression snapshot with the reviewed one in
 * `.quality-baseline.json`. Equality is exact both ways, every entry needs a
 * reason, and the count of `legacy: unreviewed` reasons is pinned so it can
 * only fall.
 */

import { z } from "zod";

export const BASELINE_FILE = ".quality-baseline.json";
export const SNAPSHOT_KEY = "config-suppressions";
export const UNREVIEWED_KEY = "config-suppressions-unreviewed";
/** The reason every entry recorded before the snapshot existed starts with. */
export const LEGACY_REASON = "legacy: unreviewed";
/** The reason `--update` writes; it fails until a person replaces it. */
export const TODO_REASON = "TODO: reason";

/** config path -> its relaxations, sorted */
export type Snapshot = ReadonlyMap<string, readonly string[]>;
/** config path -> entry -> reason */
export type Recorded = Record<string, Record<string, string>>;

const SectionSchema = z.looseObject({
  [SNAPSHOT_KEY]: z.record(z.string(), z.record(z.string(), z.string())),
  [UNREVIEWED_KEY]: z.number().int().nonnegative(),
});

export type Section = { recorded: Recorded; pinned: number };

export function parseSection(text: string): Section {
  const parsed = SectionSchema.parse(JSON.parse(text));
  return { recorded: parsed[SNAPSHOT_KEY], pinned: parsed[UNREVIEWED_KEY] };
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

function snapshotFailures(snapshot: Snapshot, recorded: Recorded): string[] {
  const failures: string[] = [];
  for (const [config, entries] of snapshot) {
    const reasons = recorded[config] ?? {};
    for (const entry of entries) {
      const reason = reasons[entry];
      if (reason === undefined) {
        failures.push(
          `new config-level suppression in ${config}: "${entry}". Remove it, or add it to "${SNAPSHOT_KEY}" in ${BASELINE_FILE} with a reason.`,
        );
      } else if (needsReason(reason)) {
        failures.push(
          `${config}: "${entry}" needs a one-line reason in ${BASELINE_FILE} (found "${reason}").`,
        );
      }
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

/** Every way the snapshot and the recorded section disagree. */
export function judgeSnapshot(snapshot: Snapshot, section: Section): string[] {
  const failures = snapshotFailures(snapshot, section.recorded);
  const unreviewed = unreviewedCount(section.recorded);
  if (unreviewed > section.pinned) {
    failures.push(
      `${String(unreviewed)} entries have the reason "${LEGACY_REASON}" but "${UNREVIEWED_KEY}" pins ${String(section.pinned)}; a new entry needs a real reason.`,
    );
  } else if (unreviewed < section.pinned) {
    failures.push(
      `only ${String(unreviewed)} entries are "${LEGACY_REASON}"; lower "${UNREVIEWED_KEY}" from ${String(section.pinned)} to ${String(unreviewed)} (--update does this).`,
    );
  }
  return failures;
}

/** Sort order that does not depend on the host's collation. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The section rewritten to the snapshot: existing reasons kept, vanished
 * entries dropped, new entries given `TODO_REASON` (which still fails), and
 * the unreviewed pin lowered to the remaining count. The pin never rises.
 */
export function updateSection(snapshot: Snapshot, section: Section): Section {
  const recorded: Recorded = {};
  for (const config of [...snapshot.keys()].sort(byCodePoint)) {
    const entries = [...(snapshot.get(config) ?? [])].sort(byCodePoint);
    if (entries.length === 0) continue;
    const reasons = section.recorded[config] ?? {};
    recorded[config] = Object.fromEntries(
      entries.map((entry) => [entry, reasons[entry] ?? TODO_REASON]),
    );
  }
  return {
    recorded,
    pinned: Math.min(section.pinned, unreviewedCount(recorded)),
  };
}

/** The baseline file's text with only this section replaced. */
export function writeSection(text: string, section: Section): string {
  const baseline = z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  baseline[SNAPSHOT_KEY] = section.recorded;
  baseline[UNREVIEWED_KEY] = section.pinned;
  return `${JSON.stringify(baseline, null, 2)}\n`;
}
