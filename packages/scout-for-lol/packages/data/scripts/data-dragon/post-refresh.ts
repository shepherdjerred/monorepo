import { $ } from "bun";
import {
  CHANGELOG_FILE,
  PATCH_NOTES_ASSET,
  PATCH_NOTES_HISTORY_ASSET,
  MONOREPO_ROOT,
} from "#scripts/update-data-dragon-paths.ts";
import {
  buildPatchChangelogEntryLiteral,
  insertChangelogEntry,
  isMinorVersionBump,
  minorVersionKey,
} from "#scripts/update-changelog.ts";
import { fetchPatches, selectPatchByMinor } from "#scripts/riot-patch.ts";
import {
  analyzePatch,
  fetchOfficialPatchNotes,
} from "#scripts/patch-analysis.ts";
import { archivePatchNotes } from "#scripts/patch-notes-archive.ts";
import { refreshPatchChangeset } from "#scripts/patch-changeset-refresh.ts";
import {
  PatchChangesetHistorySchema,
  type PatchChangeset,
} from "#src/data-dragon/patch-notes.ts";

async function savePatchChangeset(changeset: PatchChangeset): Promise<void> {
  const historyFile = Bun.file(PATCH_NOTES_HISTORY_ASSET);
  const history =
    historyFile.size === 0
      ? []
      : PatchChangesetHistorySchema.parse(await historyFile.json());
  const merged = [
    changeset,
    ...history.filter((entry) => entry.patch !== changeset.patch),
  ].sort((left, right) =>
    right.patch.localeCompare(left.patch, undefined, { numeric: true }),
  );
  await Promise.all([
    Bun.write(PATCH_NOTES_ASSET, `${JSON.stringify(changeset, null, 2)}\n`),
    Bun.write(
      PATCH_NOTES_HISTORY_ASSET,
      `${JSON.stringify(merged, null, 2)}\n`,
    ),
  ]);
  const formatResult =
    await $`cd ${MONOREPO_ROOT} && bunx oxfmt --write ${PATCH_NOTES_ASSET} ${PATCH_NOTES_HISTORY_ASSET}`.quiet();
  if (formatResult.exitCode !== 0) {
    throw new Error(
      `oxfmt failed to format patch changesets (exit ${String(formatResult.exitCode)}): ${formatResult.stderr.toString()}`,
    );
  }
}

/**
 * Append a "What's New" entry to the frontend changelog — but only on a
 * minor-version bump (16.13.x → 16.14.x). Micro-bumps, unchanged weekly
 * refreshes, and first-ever runs skip it, so the auto-merged Data Dragon PR
 * never spams the changelog.
 *
 * The entry references the REAL player-facing patch number (e.g. "26.13") pulled
 * from Riot's patch-notes feed, not the Data Dragon version ("16.13"). A
 * network/parse failure throws (fail fast); a not-yet-posted matching patch is
 * an expected timing case that skips the entry without blocking the asset PR.
 */
export async function maybeAppendChangelogEntry(
  previousVersion: string | undefined,
  version: string,
): Promise<void> {
  if (previousVersion === undefined) {
    console.log("\nℹ No previous version.json — skipping changelog entry");
    return;
  }
  if (!isMinorVersionBump(previousVersion, version)) {
    console.log(
      `\nℹ ${previousVersion} → ${version} is not a minor bump — skipping changelog entry`,
    );
    return;
  }

  const minor = Number(minorVersionKey(version).split(".")[1]);
  console.log(
    `\n📝 Resolving Riot patch notes for Data Dragon ${version} (minor .${String(minor)})...`,
  );
  const patches = await fetchPatches();
  const patch = selectPatchByMinor(patches, minor);
  if (patch === undefined) {
    // Riot hasn't posted the matching patch yet (Data Dragon led the news).
    // Expected timing, not a failure: skip the entry; the assets still update
    // and a later run adds it once the notes are live.
    console.warn(
      `\n⚠ Riot has not posted patch notes for .${String(minor)} yet (latest: ${patches[0]?.patch ?? "unknown"}). Skipping changelog entry; assets still updated.`,
    );
    return;
  }

  // `changelogHighlights` feed the "What's New" entry below. Analysis is
  // required: a missing credential, timeout or off-spec output fails the
  // refresh (and so the Temporal activity) instead of shipping a changelog
  // that silently lacks the patch summary.
  const highlights = await refreshPatchChangeset(patch, {
    fetchNotes: fetchOfficialPatchNotes,
    analyze: analyzePatch,
    save: savePatchChangeset,
    saveRaw: archivePatchNotes,
  });

  console.log(
    `📝 Adding "What's New" entry for League patch ${patch.patch}...`,
  );
  const source = await Bun.file(CHANGELOG_FILE).text();
  const updated = insertChangelogEntry(
    source,
    buildPatchChangelogEntryLiteral(patch, highlights, new Date()),
  );
  await Bun.write(CHANGELOG_FILE, updated);

  // The oxfmt gate covers changelog.tsx, so format the edit before commit or
  // the auto-merged PR fails CI. Resolve oxfmt from the monorepo root.
  const result =
    await $`cd ${MONOREPO_ROOT} && bunx oxfmt --write ${CHANGELOG_FILE}`.quiet();
  if (result.exitCode !== 0) {
    throw new Error(
      `oxfmt failed to format changelog.tsx (exit ${String(result.exitCode)}): ${result.stderr.toString()}`,
    );
  }
  console.log(`✓ Added changelog entry for League patch ${patch.patch}`);
}

export function assertSnapshotUpdateSucceeded(
  testFile: string,
  exitCode: number,
  stderr: string,
): void {
  if (exitCode === 0) {
    return;
  }

  throw new Error(
    `Snapshot update failed for ${testFile} (exit ${String(exitCode)}): ${stderr}`,
  );
}

export async function updateSnapshots(): Promise<void> {
  const scoutRoot = `${import.meta.dir}/../../../..`;

  // NO install refresh here, deliberately. This used to run a second root
  // `bun install --force` to defeat the content-hashed COPY the linker made at
  // `node_modules/.bun/@scout-for-lol+data@…`, which otherwise served snapshot
  // tests stale assets after Riot renamed an icon (PhaseRush.png →
  // StormraidersSurgeRuneIcon2.png in DDragon 16.9.1).
  //
  // The isolated-linker migration removed that copy: workspace packages are now
  // plain symlinks to source (`backend/node_modules/@scout-for-lol/data ->
  // ../../../data`, nothing under `node_modules/.bun/`), and assets resolve via
  // `new URL(path, import.meta.url)`, which follows the symlink into the tree
  // this script just wrote. Freshly-downloaded assets are already live.
  //
  // The refresh was not merely redundant — `bun install --force` means "request
  // the latest versions from the registry", so it re-resolved dependencies and
  // dirtied `bun.lock`, which the Data Dragon allowlist rejects. That failed
  // every scheduled run from 2026-08-12.

  const snapshotTests = [
    {
      cwd: `${scoutRoot}/packages/report`,
      tests: [
        "src/dataDragon/__snapshots__/summoner.test.ts",
        "src/dataDragon/__snapshots__/version.test.ts",
        "src/html/arena/__snapshots__/realdata.integration.test.ts",
        "src/html/ranked-banner/banner.integration.test.ts",
        "src/html/ranked-square/square.integration.test.ts",
      ],
    },
    {
      cwd: `${scoutRoot}/packages/backend`,
      tests: ["src/league/model/__tests__/arena.realdata.integration.test.ts"],
    },
  ];

  for (const { cwd, tests } of snapshotTests) {
    for (const testPath of tests) {
      const testFile = testPath.includes("__snapshots__")
        ? testPath.replace("__snapshots__/", "").replace(".snap", "")
        : testPath;

      console.log(`  Updating: ${testFile}`);
      const result = await $`cd ${cwd} && bun run test -- ${testFile} --update`
        .quiet()
        .nothrow();
      assertSnapshotUpdateSucceeded(
        testFile,
        result.exitCode,
        result.stderr.toString(),
      );
    }
  }
}
