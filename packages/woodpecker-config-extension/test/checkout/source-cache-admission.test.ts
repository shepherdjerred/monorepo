import { afterEach, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "#src/checkout/git.ts";
import {
  ceilingBytes,
  reserveSnapshot,
  SOURCE_CACHE_CEILING,
  surveySnapshots,
} from "#src/checkout/admission.ts";
import { checkoutSource } from "#src/checkout/snapshot.ts";
const { join } = path;

const GIB = 1024 ** 3;
/** One monorepo snapshot on 2026-12-03: 1,247,308,780 declared bytes. */
const SNAPSHOT = 1_247_308_780;
const CLAIM = 20 * GIB;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "ci-source-admission-test-"));
  roots.push(root);
  return root;
}

let sequence = 0;
async function published(parent: string, bytes: number) {
  sequence += 1;
  const commit = sequence.toString(16).padStart(40, "0");
  await mkdir(join(parent, commit), { recursive: true });
  await Bun.write(
    join(parent, commit, "manifest.json"),
    JSON.stringify({
      version: 1,
      repository: "https://github.com/shepherdjerred/monorepo.git",
      commit,
      tree: "f".repeat(40),
      objectBytes: bytes,
    }),
  );
}

const commit = (n: number) => n.toString(16).padStart(40, "a");

test("a 20 GiB claim admits proposals to 14 GiB and main to 17 GiB", () => {
  expect(SOURCE_CACHE_CEILING).toEqual({ main: 0.85, proposal: 0.7 });
  expect(ceilingBytes("proposal", CLAIM)).toBe(Math.floor(0.7 * CLAIM));
  expect(ceilingBytes("main", CLAIM)).toBe(Math.floor(0.85 * CLAIM));
  // Collection keeps six snapshots (8 GiB target). Between two collections a
  // burst may then add six proposal snapshots and two more for main, short of
  // the seventeen that fill the quota. On 2026-12-03 twelve landed in one
  // window on top of the six, and every checkout on the claim hit EDQUOT.
  expect(Math.floor(ceilingBytes("proposal", CLAIM) / SNAPSHOT)).toBe(12);
  expect(Math.floor(ceilingBytes("main", CLAIM) / SNAPSHOT)).toBe(14);
  expect(Math.floor(CLAIM / SNAPSHOT)).toBe(17);
});

test("a burst of distinct commits stops at the ceiling instead of the quota", async () => {
  const parent = join(await scratch(), "v1", "a".repeat(64));
  for (let index = 0; index < 6; index++) await published(parent, SNAPSHOT);
  const ceiling = ceilingBytes("proposal", CLAIM);
  // Twenty concurrent misses, as when a backlog of pull requests starts.
  const reservations = await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      reserveSnapshot({
        parent,
        commit: commit(index),
        bytes: SNAPSHOT,
        ceiling,
      }),
    ),
  );
  // Simultaneous writers may all refuse one another; none may overshoot.
  const admitted = reservations.filter((entry) => entry !== undefined);
  expect(admitted.length).toBeLessThanOrEqual(6);
  const survey = await surveySnapshots(parent, SNAPSHOT);
  expect(survey.total).toBeLessThanOrEqual(ceiling);
  // Refused reservations leave nothing behind.
  expect(await readdir(parent)).toHaveLength(6 + admitted.length);
  // Misses arriving one after another fill the claim exactly to the ceiling.
  const sequential: (string | undefined)[] = [];
  for (let index = 20; index < 40; index++)
    sequential.push(
      await reserveSnapshot({
        parent,
        commit: commit(index),
        bytes: SNAPSHOT,
        ceiling,
      }),
    );
  expect(
    admitted.length + sequential.filter((entry) => entry !== undefined).length,
  ).toBe(6);
  expect(sequential.at(-1)).toBeUndefined();
});

test("main keeps headroom a proposal burst cannot take", async () => {
  const parent = join(await scratch(), "v1", "a".repeat(64));
  for (let index = 0; index < 12; index++) await published(parent, SNAPSHOT);
  const proposal = await reserveSnapshot({
    parent,
    commit: commit(1),
    bytes: SNAPSHOT,
    ceiling: ceilingBytes("proposal", CLAIM),
  });
  expect(proposal).toBeUndefined();
  const main = await reserveSnapshot({
    parent,
    commit: commit(2),
    bytes: SNAPSHOT,
    ceiling: ceilingBytes("main", CLAIM),
  });
  expect(main).toBeDefined();
});

test("a copy in flight that has not declared its size counts as a full snapshot", async () => {
  const parent = join(await scratch(), "v1", "a".repeat(64));
  await mkdir(join(parent, `${commit(1)}.tmp-${crypto.randomUUID()}`), {
    recursive: true,
  });
  expect(await surveySnapshots(parent, SNAPSHOT)).toEqual({
    total: SNAPSHOT,
    largest: SNAPSHOT,
  });
  await expect(
    reserveSnapshot({
      parent,
      commit: commit(2),
      bytes: SNAPSHOT,
      ceiling: SNAPSHOT,
    }),
  ).resolves.toBeUndefined();
});

test("an unexpected cache entry fails loudly", async () => {
  const parent = join(await scratch(), "v1", "a".repeat(64));
  await mkdir(join(parent, "not-a-snapshot"), { recursive: true });
  await expect(surveySnapshots(parent, 0)).rejects.toThrow(
    "Unexpected source cache snapshot entry",
  );
});

async function repository(root: string) {
  const origin = join(root, "origin");
  await mkdir(origin);
  await git(origin, ["init", "--quiet"]);
  await Bun.write(join(origin, "run.sh"), "#!/bin/sh\necho checked\n");
  await chmod(join(origin, "run.sh"), 0o755);
  await git(origin, ["add", "run.sh"]);
  await git(origin, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "fixture",
  ]);
  return { origin, commit: await git(origin, ["rev-parse", "HEAD"]) };
}

async function nextCommit(origin: string) {
  await Bun.write(join(origin, "added.txt"), "second revision\n");
  await git(origin, ["add", "added.txt"]);
  await git(origin, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "second",
  ]);
  return git(origin, ["rev-parse", "HEAD"]);
}

function lockCounter() {
  const lock = { released: 0, release: () => void 0 };
  lock.release = () => {
    lock.released += 1;
  };
  return lock;
}

test("a miss over the ceiling checks out, frees its commit lock before fetching and publishes nothing", async () => {
  const root = await scratch();
  const { origin, commit: first } = await repository(root);
  const cache = join(root, "cache");
  const publisher = join(root, "publisher");
  await mkdir(publisher);
  const kept = lockCounter();
  expect(
    await checkoutSource({
      workspace: publisher,
      repository: origin,
      commit: first,
      cache,
      tier: "proposal",
      releaseCommitLock: kept.release,
    }),
  ).toMatchObject({ cache: "miss", published: true });
  expect(kept.released).toBe(0);
  const [key] = await readdir(join(cache, "v1"));
  if (key === undefined) throw new Error("Missing repository directory");
  const parent = join(cache, "v1", key);
  const contents = await readdir(join(parent, first));
  expect(contents.toSorted()).toEqual(["manifest.json", "objects", "shallow"]);

  // The published snapshot sizes the next reservation, so a full claim
  // refuses it before the fetch rather than after.
  const second = await nextCommit(origin);
  const refused = join(root, "refused");
  await mkdir(refused);
  const freed = lockCounter();
  const result = await checkoutSource({
    workspace: refused,
    repository: origin,
    commit: second,
    cache,
    tier: "main",
    capacity: 1,
    releaseCommitLock: freed.release,
  });
  expect(result).toMatchObject({ cache: "miss", published: false });
  expect(freed.released).toBe(1);
  expect(await git(refused, ["rev-parse", "HEAD"])).toBe(second);
  expect(await git(refused, ["status", "--porcelain"])).toBe("");
  await git(refused, ["fsck", "--full"]);
  expect(await readdir(parent)).toEqual([first]);

  // A hit needs no room.
  const warm = join(root, "warm");
  await mkdir(warm);
  expect(
    await checkoutSource({
      workspace: warm,
      repository: origin,
      commit: first,
      cache,
      tier: "proposal",
      capacity: 1,
    }),
  ).toMatchObject({ cache: "hit", published: false });
});

test("an empty cache's first miss is still held to the ceiling once its size is known", async () => {
  const root = await scratch();
  const { origin, commit: sha } = await repository(root);
  const cache = join(root, "cache");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  const lock = lockCounter();
  expect(
    await checkoutSource({
      workspace,
      repository: origin,
      commit: sha,
      cache,
      tier: "main",
      capacity: 1,
      releaseCommitLock: lock.release,
    }),
  ).toMatchObject({ cache: "miss", published: false });
  expect(lock.released).toBe(1);
  expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(sha);
  const [key] = await readdir(join(cache, "v1"));
  if (key === undefined) throw new Error("Missing repository directory");
  expect(await readdir(join(cache, "v1", key))).toEqual([]);
});
