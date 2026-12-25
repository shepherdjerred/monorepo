/**
 * The snapshot of every non-oxlint tool config: each tracked file a collector
 * claims, read and turned into its relaxations. Sandbox code is not linted by
 * CI, so it is not read here either.
 */

import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import {
  cargo,
  editorconfig,
  msbuild,
  pmd,
  pyproject,
  pyright,
  ruff,
} from "./build-tools.ts";
import { byCodePoint, type Snapshot, type Stated } from "./judge.ts";
import {
  gitleaks,
  jscpd,
  knip,
  languageCoverage,
  markdownlint,
  oxfmt,
  shellcheckrc,
  trivyignore,
} from "./repo-tools.ts";
import {
  complianceExemptions,
  lintScripts,
  toolWrappers,
} from "./script-tools.ts";
import type { Collector } from "./tool-collector.ts";
import {
  golangci,
  hadolint,
  kubeLinter,
  phpstan,
  swiftlint,
  swiftlintBaseline,
} from "./yaml-tools.ts";

/** In match order: the first collector whose `file` matches reads a path. */
export const COLLECTORS: readonly Collector[] = [
  hadolint,
  kubeLinter,
  golangci,
  swiftlintBaseline,
  swiftlint,
  phpstan,
  editorconfig,
  msbuild,
  pmd,
  cargo,
  ruff,
  pyright,
  pyproject,
  markdownlint,
  oxfmt,
  jscpd,
  knip,
  gitleaks,
  trivyignore,
  shellcheckrc,
  languageCoverage,
  complianceExemptions,
  toolWrappers,
  lintScripts,
];

export type ToolSnapshot = {
  snapshot: Snapshot;
  stated: Stated;
  /** config path -> its collector's family */
  families: ReadonlyMap<string, string>;
};

export function collectorFor(path: string): Collector | undefined {
  if (path.startsWith("sandbox/")) return undefined;
  return COLLECTORS.find((collector) => collector.file.test(path));
}

/** Every tracked tool config's relaxations. */
export async function collectToolSnapshot(): Promise<ToolSnapshot> {
  const tracked = await trackedExistingFiles([
    ...new Set(COLLECTORS.flatMap((collector) => collector.pathspecs)),
  ]);
  const snapshot = new Map<string, string[]>();
  const stated = new Map<string, Map<string, string>>();
  const families = new Map<string, string>();
  for (const path of [...new Set(tracked)].sort(byCodePoint)) {
    const collector = collectorFor(path);
    if (collector === undefined) continue;
    const entries = collector.entries(path, await Bun.file(path).text());
    if (entries.size === 0) continue;
    snapshot.set(path, [...entries.keys()].sort(byCodePoint));
    families.set(path, collector.family);
    const reasons = new Map(
      [...entries].flatMap(([entry, reason]): [string, string][] =>
        reason === undefined ? [] : [[entry, reason]],
      ),
    );
    if (reasons.size > 0) stated.set(path, reasons);
  }
  return { snapshot, stated, families };
}
