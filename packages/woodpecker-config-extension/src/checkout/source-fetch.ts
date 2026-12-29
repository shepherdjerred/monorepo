import path from "node:path";
import { git, verifyObjects } from "./git.ts";
import { objectBytes } from "./restore.ts";
import { fetchPageDates } from "./page-dates.ts";
import { useCompactGolden } from "./use-compact-golden.ts";
import type { GoldenMarker } from "./golden.ts";
const { join } = path;

/**
 * A golden clone already holds a recent main commit's objects, which a
 * depth-one fetch negotiates against like an incremental seed.
 */
export async function goldenObjects(workspace: string) {
  return {
    seedSha: undefined,
    initialBytes: await objectBytes(join(workspace, ".git", "objects")),
  };
}

/** Eager fetch and full integrity check for every store, including compact ones. */
export async function fetchExact(
  workspace: string,
  commit: string,
  initialBytes: number,
  remote = "origin",
) {
  const downloadStarted = performance.now();
  await git(workspace, [
    "fetch",
    "--no-tags",
    "--depth=1",
    "--no-filter",
    remote,
    `+${commit}:`,
  ]);
  const downloadMs = performance.now() - downloadStarted;
  return checkedObjects(workspace, commit, initialBytes, downloadMs);
}

async function checkedObjects(
  workspace: string,
  commit: string,
  initialBytes: number,
  downloadMs: number,
) {
  const tree = await verifyObjects(workspace, commit);
  const storedBytes = await objectBytes(join(workspace, ".git", "objects"));
  return {
    tree,
    downloadMs,
    storedBytes,
    fetchedBytes: Math.max(0, storedBytes - initialBytes),
  };
}

const privateStore = {
  hit: false,
  published: false,
  seedSha: undefined,
  snapshot: undefined,
};

// The short-lived second copy of the origin delta counts towards object
// writes too. The existing recent pack is linked and contributes no bytes.
async function pageInput(workspace: string, commit: string) {
  const before = await goldenObjects(workspace);
  const started = performance.now();
  const receipt = await fetchPageDates(workspace, commit);
  const downloadMs = performance.now() - started;
  const after = await goldenObjects(workspace);
  return {
    receipt,
    before,
    downloadMs,
    fetchedBytes: Math.max(0, after.initialBytes - before.initialBytes),
  };
}

export async function privateObjects(
  input: {
    workspace: string;
    repository: string;
    compact?: boolean | "train" | "pages";
  },
  commit: string,
  golden: GoldenMarker,
) {
  const { workspace, repository } = input;
  const train = input.compact === true ? undefined : golden.trainPack;
  const page =
    input.compact === "pages" ? await pageInput(workspace, commit) : undefined;
  const receipt = page?.receipt;
  if (page !== undefined && (receipt === undefined || train === undefined)) {
    const checked = await checkedObjects(
      workspace,
      commit,
      page.before.initialBytes,
      page.downloadMs,
    );
    return { ...privateStore, ...checked, compact: false, receipt };
  }
  const source = await useCompactGolden(workspace, repository, golden.commit, {
    train,
    keepSource: page !== undefined,
  });
  try {
    const seed = await goldenObjects(workspace);
    const fetched = await fetchExact(
      workspace,
      commit,
      seed.initialBytes,
      source.remote,
    );
    return {
      ...privateStore,
      ...fetched,
      fetchedBytes: fetched.fetchedBytes + (page?.fetchedBytes ?? 0),
      downloadMs: fetched.downloadMs + (page?.downloadMs ?? 0),
      compact: true,
      receipt,
    };
  } finally {
    await source.release?.();
  }
}
