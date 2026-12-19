/**
 * The merge-base half of the legacy rule: which `legacy: unreviewed` entries
 * already existed before this change.
 *
 * The base is `CI_CHANGED_BASE` (Woodpecker sets it to the PR's merge base
 * after fetching both histories) or `origin/main`, the same resolution as the
 * cap ratchet; an unresolvable base throws rather than passing. Only entries
 * the base did not record as legacy are looked up, so on a steady tree this
 * reads one blob, the base's baseline.
 */

import { runAllowExit } from "../../lib/run.ts";
import { resolveChangeBase } from "../../tools/change-scope.ts";
import {
  BASELINE_FILE,
  legacyCandidates,
  legacyFailures,
  parseBaseRecorded,
  type Recorded,
} from "./judge.ts";
import { collectorFor } from "./tools.ts";

/** A file's text at `base`, or undefined when it did not exist there. */
async function textAt(
  root: string,
  base: string,
  path: string,
): Promise<string | undefined> {
  const result = await runAllowExit(["git", "show", `${base}:${path}`], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return result.exitCode === 0 ? result.stdout : undefined;
}

/**
 * Entries filed as legacy that are new since the merge base. A config that
 * no text collector reads (an `oxlint.config.ts`, which must be imported)
 * cannot be re-read at the base, so its legacy entries must be recorded there.
 */
export async function legacyFailuresSinceBase(
  root: string,
  recorded: Recorded,
): Promise<string[]> {
  const base = await resolveChangeBase(
    "check-config-suppressions",
    root,
    Bun.env,
  );
  const baseRecorded = parseBaseRecorded(
    await textAt(root, base, BASELINE_FILE),
  );
  const existed = new Set<string>();
  for (const [config, entries] of legacyCandidates(recorded, baseRecorded)) {
    const collector = collectorFor(config);
    const text =
      collector === undefined ? undefined : await textAt(root, base, config);
    if (collector === undefined || text === undefined) continue;
    const atBase = collector.entries(config, text);
    for (const entry of entries) {
      if (atBase.has(entry)) existed.add(`${config}\0${entry}`);
    }
  }
  return legacyFailures(recorded, baseRecorded, (config, entry) =>
    existed.has(`${config}\0${entry}`),
  );
}
