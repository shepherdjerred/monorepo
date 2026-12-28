/**
 * History shared by the golden workspace and the steps that clone it.
 *
 * A workspace is a ZFS clone of the golden, so every byte a step writes that
 * the golden already holds becomes a new write on the CI node. A workspace
 * fetches `SHALLOW_HISTORY_DEPTH` commits; the checkout leaves `HEAD` as a
 * depth-one commit, so against a golden without a named history ref Git's
 * negotiation advertised no ancestors and the server re-sent every blob those
 * commits changed (about 1.5 GB per workspace). The golden now holds its
 * history under a named ref, which negotiation does find.
 */

/** Commits of history a verification workspace fetches for changed-file bases. */
export const SHALLOW_HISTORY_DEPTH = 100;

/**
 * Comparing trees needs just the train parent. When rebuilding the members,
 * fetching only two commits marks the parent shallow again, hiding already
 * fetched merge bases and forcing an extra deepen for ordinary branches.
 */
export function mergeTrainBaseCommands(
  baseSha: string,
  history: "parent" | "members",
): string[] {
  if (!/^[a-f0-9]{40}$/u.test(baseSha)) {
    throw new Error("Invalid merge-train base SHA");
  }
  const depth = history === "members" ? SHALLOW_HISTORY_DEPTH : 2;
  return [
    `git fetch --no-tags --depth=${depth.toString()} origin "$CI_COMMIT_SHA"`,
    `test "$(git rev-parse HEAD^)" = ${baseSha}`,
    `export CI_CHANGED_BASE=${baseSha}`,
  ];
}

/**
 * Turn off automatic repacking in this workspace's own repository.
 *
 * A fetch otherwise runs `git maintenance run --auto` detached, which writes a
 * commit graph and multi-pack index and may repack. The workspace is
 * discarded when the step ends, so none of that is ever read back.
 */
export const GIT_MAINTENANCE_OFF = [
  "git config gc.auto 0",
  "git config maintenance.auto false",
] as const;

/**
 * Keep the golden workspace's history complete, and name it.
 *
 * The golden holds full history on purpose: a pull request more than
 * `SHALLOW_HISTORY_DEPTH` commits behind main would otherwise deepen-fetch in
 * every workspace (`ensure-ancestor.ts`), writing what the golden could have
 * held once. So this fetch never passes `--depth`, which would cut a
 * full-history golden down to that many commits and let `gc` prune the rest.
 * A golden that arrives shallow (a depth-one checkout) is completed with
 * `--unshallow`; one that is already complete only gets the verified commit.
 * The fetch is by commit: main may already have moved past it.
 *
 * The remote-tracking ref is what lets a clone's fetch negotiate against these
 * objects. Garbage collection then drops what an earlier generation left
 * unreachable and consolidates its packs, so the golden keeps
 * exactly its history rather than growing with every refresh. Automatic
 * maintenance is switched off first (see `GIT_MAINTENANCE_OFF`) so the clones
 * inherit that setting; the explicit `gc` below is unaffected.
 */
export function goldenHistoryCommands(): string[] {
  return [
    // Stored in the golden's own config, which every clone copies, so a clone
    // never starts a maintenance run on its first fetch either.
    ...GIT_MAINTENANCE_OFF,
    'if [ "$(git rev-parse --is-shallow-repository)" = true ]; then git fetch --no-tags --unshallow origin "$(git rev-parse HEAD)"; else git fetch --no-tags origin "$(git rev-parse HEAD)"; fi',
    'git update-ref "refs/remotes/origin/$CI_REPO_DEFAULT_BRANCH" HEAD',
    "git reflog expire --expire=now --all",
    // The publisher now packs recent history separately during this GC.
    // A replay of an earlier source still needs the original GC here.
    "if [ ! -f packages/woodpecker-config-extension/src/checkout/train-pack.ts ]; then git gc --prune=now --quiet; fi",
  ];
}
