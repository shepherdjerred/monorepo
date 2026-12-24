/**
 * The merge-base half of the legacy rule: which `legacy: unreviewed` entries
 * already existed before this change.
 *
 * The base is `CI_CHANGED_BASE` or `origin/main`, the same resolution as the
 * cap ratchet; an unresolvable base throws rather than passing. Woodpecker
 * sets it to a PR's merge base, a stack's base, or the main commit a Merge
 * Train was assembled on, so a train's combined tree is compared with main and
 * every batch's entries are judged. On a steady tree this reads one blob, the
 * base's baseline.
 */

import { run } from "../../lib/run.ts";
import {
  changedFiles,
  resolveChangeBase,
  textAt,
  type Environment,
} from "../../tools/change-scope.ts";
import {
  BASELINE_FILE,
  legacyCandidates,
  legacyFailures,
  parseBaseRecorded,
  type Recorded,
} from "./judge.ts";
import { collectorFor } from "./tools.ts";

const COLLECTOR_SOURCE =
  /^scripts\/checks\/config-suppressions\/(?!.*\.test\.ts$)/u;

/**
 * Legacy entries of configs `base` recorded nothing for, whose relaxation was
 * already in the config there. None when the collectors are the ones `base`
 * had: they reported the entry there too, so it was merged unrecorded and
 * needs a reason. A config that no text collector reads (an
 * `oxlint.config.ts`, which must be imported) cannot be re-read at the base,
 * so its legacy entries must be recorded there.
 */
async function bootstrapped(
  root: string,
  base: string,
  candidates: ReadonlyMap<string, readonly string[]>,
): Promise<Set<string>> {
  const existed = new Set<string>();
  if (candidates.size === 0) return existed;
  const changed = await changedFiles(root, base);
  if (![...changed].some((file) => COLLECTOR_SOURCE.test(file))) return existed;
  for (const [config, entries] of candidates) {
    const collector = collectorFor(config);
    if (collector === undefined) continue;
    const text = await textAt(root, base, config);
    if (text === undefined) continue;
    const atBase = collector.entries(config, text);
    for (const entry of entries) {
      if (atBase.has(entry)) existed.add(`${config}\0${entry}`);
    }
  }
  return existed;
}

async function failuresSince(
  root: string,
  base: string,
  recorded: Recorded,
): Promise<string[]> {
  const baseRecorded = parseBaseRecorded(
    await textAt(root, base, BASELINE_FILE),
  );
  const existed = await bootstrapped(
    root,
    base,
    legacyCandidates(recorded, baseRecorded),
  );
  return legacyFailures(recorded, baseRecorded, (config, entry) =>
    existed.has(`${config}\0${entry}`),
  );
}

/**
 * Entries filed as legacy that are new since the merge base. When the base is
 * HEAD itself (a main build with no green predecessor, or one re-run after it
 * passed) the comparison would only see uncommitted edits, so what HEAD
 * committed is also compared with its parent.
 */
export async function legacyFailuresSinceBase(
  root: string,
  recorded: Recorded,
  env: Environment = Bun.env,
): Promise<string[]> {
  const base = await resolveChangeBase("check-config-suppressions", root, env);
  const failures = await failuresSince(root, base, recorded);
  const head = await run(["git", "rev-parse", "HEAD"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  if (base !== head.stdout.trim()) return failures;
  const committed = parseBaseRecorded(await textAt(root, base, BASELINE_FILE));
  return [
    ...new Set([
      ...failures,
      ...(await failuresSince(root, `${base}^`, committed)),
    ]),
  ];
}
