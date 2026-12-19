import { parseArgs } from "node:util";
import { formatChampionMeta } from "./format-champion-meta.ts";
import {
  buildChampionMetaSnapshot,
  buildChampionMetaSnapshotV2,
} from "#src/lib/champion-meta/refresh.ts";
import {
  assertSnapshotWithinBudget,
  serializeSnapshotV2,
} from "#src/lib/champion-meta/snapshot-v2-files.ts";
import {
  changedFileCount,
  refreshSnapshotDirectory,
} from "#src/lib/champion-meta/snapshot-v2-fs.ts";

/**
 * Regenerate the committed champion-meta snapshot from a deployed meta API.
 *
 *   bun run refresh-champion-meta --origin https://scout-for-lol.com --snapshot-dir <absolute .../champion-meta>
 *   bun run refresh-champion-meta --origin ... --output <absolute path>
 *
 * `--snapshot-dir` selects the guarded split snapshot. It takes precedence over
 * the legacy `--output` argument still passed by deployed Temporal workers.
 * Use `--output` alone for an ad hoc single-file export.
 */
const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    output: { type: "string" },
    "snapshot-dir": { type: "string" },
  },
});
const { origin, output } = values;
const snapshotDir = values["snapshot-dir"];
const usage =
  "Usage: --origin <meta API origin> (--snapshot-dir <absolute .../champion-meta> | --output <absolute path>)";
if (origin === undefined) throw new Error(usage);

if (snapshotDir === undefined) {
  if (output === undefined) throw new Error(usage);
  const snapshot = await buildChampionMetaSnapshot({ origin });
  await Bun.write(output, await formatChampionMeta(JSON.stringify(snapshot)));
  console.warn(
    `champion-meta snapshot: ${snapshot.champions.length.toString()} champions from ${origin}`,
  );
} else {
  const split = await buildChampionMetaSnapshotV2({ origin });
  const files = serializeSnapshotV2(split);
  assertSnapshotWithinBudget(files);
  const changes = await refreshSnapshotDirectory(snapshotDir, files);
  console.warn(
    `champion-meta snapshot v2: ${split.champions.size.toString()} champions, ${split.matchups.size.toString()} matchups in ${files.size.toString()} files; ${changedFileCount(changes).toString()} changed (${changes.added.length.toString()} added, ${changes.modified.length.toString()} rewritten, ${changes.removed.length.toString()} removed)`,
  );
}
