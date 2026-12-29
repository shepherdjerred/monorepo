import { git } from "./git.ts";

const reader = "scripts/ci/verify/page-dates.ts";

// Mirror Starlight's getAllNewestCommitDate, including clock skew and renames.
// Read each collection separately so Git simplifies merges the same way.
async function pageDates(workspace: string, commit: string, site: string) {
  const docs = `${site}/src/content/docs`;
  const history = await git(workspace, [
    "log",
    "--format=t:%ct",
    "--name-only",
    "-z",
    commit,
    "--",
    docs,
  ]);
  const dates = new Map<string, number>();
  let timestamp = 0;
  for (const raw of history.split("\0")) {
    const entry = raw.replace(/^\n/u, "");
    if (entry === "") continue;
    if (/^t:\d+$/u.test(entry)) {
      timestamp = Number(entry.slice(2)) * 1000;
      continue;
    }
    if (timestamp === 0 || !entry.startsWith(`${docs}/`))
      throw new Error("Invalid documentation history");
    dates.set(entry, Math.max(timestamp, dates.get(entry) ?? 0));
  }
  const files = await git(workspace, [
    "ls-tree",
    "-r",
    "--name-only",
    "-z",
    commit,
    "--",
    docs,
  ]);
  const result: Record<string, number> = {};
  for (const file of files.split("\0")) {
    if (!/\.mdx?$/iu.test(file)) continue;
    const date = dates.get(file);
    if (date === undefined) throw new Error(`No Git history for ${file}`);
    result[file.slice(site.length + 1)] = date;
  }
  return result;
}

/**
 * Fetch just the delta into the complete, named golden before cutting history.
 * An older replay without the reader keeps the full checkout. Neither a
 * shallow edge nor a different checkout's current HEAD can date a page.
 */
export async function fetchPageDates(workspace: string, commit: string) {
  if (
    (await git(workspace, ["rev-parse", "--is-shallow-repository"])) !== "false"
  )
    throw new Error("Golden history is incomplete");
  await git(workspace, [
    "fetch",
    "--no-tags",
    "--no-filter",
    "--no-recurse-submodules",
    "origin",
    `+${commit}:`,
  ]);
  if (
    (await git(workspace, ["ls-tree", "--name-only", commit, "--", reader])) !==
    reader
  )
    return;
  return {
    version: 1,
    commit,
    wiki: await pageDates(workspace, commit, "packages/docs/wiki"),
    scout: await pageDates(
      workspace,
      commit,
      "packages/scout-for-lol/packages/docs-site",
    ),
  };
}
