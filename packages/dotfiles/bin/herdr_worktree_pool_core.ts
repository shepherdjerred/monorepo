import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import {
  shareWithMainCheckout,
  slug,
  type Toolkit,
} from "./herdr_new_worktree_core.ts";
import { poolSlots, type PoolLocation } from "./herdr_worktree/pool-slots.ts";
import { measureStage, type StageMs } from "./herdr_worktree/timing.ts";

const {
  adminAt,
  branchExists,
  checked,
  cleanDetached,
  directoryFor,
  exists,
  fetchMain,
  git,
  knownWorktrees,
  locked,
  lockReason,
  originMain,
  poolLock,
  readSlots,
  readySlots,
  samePath,
  slotName,
  writeSlot,
} = poolSlots;

const capacity = 3;

export type Allocation = PoolLocation & {
  readonly branch: string;
  readonly generated: boolean;
};

/**
 * Fill the pool to its capacity. With a `toolkit`, each slot made here starts
 * sharing its unchanged files with the main checkout in the background; a
 * claim repeats that for the checkout the slot becomes, whose path differs.
 */
export async function replenish(
  location: PoolLocation,
  refresh: boolean,
  toolkit?: Toolkit,
): Promise<number> {
  await mkdir(location.root, { recursive: true });
  const [repo, root] = await Promise.all([
    realpath(location.repo),
    realpath(location.root),
  ]);
  if (refresh && process.platform === "win32") {
    // Claimed checkouts also need ordinary agent Git commands to work on
    // long paths. Linked worktrees share the main repository's local config.
    checked(
      await git(repo, ["config", "--local", "core.longpaths", "true"]),
      "Enable long paths for the Windows monorepo",
    );
  }
  const directory = await directoryFor(repo, root);
  const claimLock = path.join(directory, "claim.sqlite");
  return locked(path.join(directory, "refill.sqlite"), async () => {
    let count = await locked(claimLock, async () => {
      const slots = await readSlots(directory);
      const recorded = new Set(slots.map((slot) => slot.name));
      for (const candidate of await knownWorktrees(repo)) {
        const name = path.basename(candidate);
        if (
          !samePath(path.dirname(candidate), directory) ||
          !slotName.test(name) ||
          recorded.has(name)
        )
          continue;
        const admin = await adminAt(candidate);
        if (
          admin !== null &&
          (await cleanDetached(candidate, admin)) &&
          (await poolLock(repo, candidate, admin, false))
        )
          await writeSlot(directory, { name, admin, target: null });
      }
      const ready = await readySlots(repo, root, directory);
      return ready.length;
    });
    if (count >= capacity) return count;
    const tip = refresh
      ? await locked(claimLock, async () => fetchMain(repo))
      : checked(
          await git(repo, ["rev-parse", "--verify", `${originMain}^{commit}`]),
          "Resolve origin/main",
        );
    for (
      let prepared = 0;
      count < capacity && prepared < capacity;
      prepared++
    ) {
      const name = `slot-${randomUUID()}`;
      const candidate = path.join(directory, name);
      checked(
        await git(repo, [
          "worktree",
          "add",
          "--detach",
          "--lock",
          "--reason",
          lockReason,
          "--",
          candidate,
          tip,
        ]),
        "Prepare worktree pool slot",
      );
      const admin = await adminAt(candidate);
      if (admin === null || !(await cleanDetached(candidate, admin)))
        throw new Error(
          `Prepared worktree ${name} did not verify as clean and detached.`,
        );
      count = await locked(claimLock, async () => {
        await writeSlot(directory, { name, admin, target: null });
        const ready = await readySlots(repo, root, directory);
        if (!ready.some((slot) => slot.name === name))
          throw new Error(
            `Prepared worktree ${name} was not ready after publishing.`,
          );
        return ready.length;
      });
      await shareWithMainCheckout(toolkit, candidate);
    }
    return count;
  });
}

async function chooseCheckout(
  input: Allocation,
): Promise<{ branch: string; target: string; existing: boolean }> {
  const { repo, root } = input;
  const worktrees = await knownWorktrees(repo);
  let branch = input.branch;
  for (let attempt = 1; attempt <= 99; attempt++) {
    const verified = checked(
      await git(repo, ["check-ref-format", "--branch", branch]),
      "Invalid worktree branch",
    );
    if (verified !== branch)
      throw new Error("Use a literal worktree branch name.");
    const folder = slug(branch);
    if (folder === "" || folder === "." || folder === "..")
      throw new Error("Branch has no usable worktree folder name.");
    const target = path.join(root, folder);
    const existing = await branchExists(repo, branch);
    const occupied =
      worktrees.some((entry) => samePath(entry, target)) ||
      (await exists(target));
    if (!occupied && !(existing && input.generated))
      return { branch, target, existing };
    if (!input.generated)
      throw new Error(`Worktree path already exists: ${target}`);
    const suffix = `-${String(attempt + 1)}`;
    branch = `${input.branch.slice(0, 40 - suffix.length).replace(/[./-]+$/, "")}${suffix}`;
  }
  throw new Error(`Every generated name for ${input.branch} is taken.`);
}

/**
 * Allocate on this computer, which owns the worktree even when the worker
 * reached it through `hc exec`, and start the final-path dedupe here.
 */
export async function allocate(
  input: Allocation,
  pooled: boolean,
  toolkit?: Toolkit,
) {
  await mkdir(input.root, { recursive: true });
  const [repo, root] = await Promise.all([
    realpath(input.repo),
    realpath(input.root),
  ]);
  const directory = await directoryFor(repo, root);
  const stageMs: StageMs = {};
  const checkout = await locked(
    path.join(directory, "claim.sqlite"),
    async () => {
      const location = { ...input, repo, root };
      const { branch, target, existing } = await chooseCheckout(location);
      const tip = existing
        ? branch
        : await measureStage(stageMs, "fetch", () => fetchMain(repo));
      const start = performance.now();
      const [slot] =
        pooled && !existing ? await readySlots(repo, root, directory, 1) : [];
      if (slot === undefined) {
        const create = existing ? [] : ["-b", branch];
        checked(
          await git(repo, ["worktree", "add", ...create, "--", target, tip]),
          existing
            ? "Open existing branch"
            : "Create worktree from origin/main",
        );
      } else {
        await writeSlot(directory, { ...slot, target });
        const from = path.join(directory, slot.name);
        checked(
          await git(repo, ["worktree", "unlock", "--", from]),
          "Release staged worktree protection",
        );
        checked(
          await git(repo, ["worktree", "move", "--", from, target]),
          "Claim staged worktree",
        );
        checked(
          await git(target, ["switch", "-c", branch, tip]),
          "Start branch at origin/main",
        );
        await rm(path.join(directory, `${slot.name}.json`));
      }
      const elapsed = Math.round(performance.now() - start);
      stageMs[slot === undefined ? "checkout" : "claim"] = elapsed;
      return { branch, path: target };
    },
  );
  const dedupe = await shareWithMainCheckout(toolkit, checkout.path);
  return { ...checkout, dedupe, stageMs };
}
