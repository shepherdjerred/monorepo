import { afterEach, expect, test } from "vitest";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Subprocess } from "bun";
import {
  ceilingBytes,
  reserveSnapshot,
  resizeReservation,
  surveySnapshots,
} from "#src/checkout/admission.ts";
import {
  CLAIM,
  commitId,
  published,
  removeScratch,
  scratch,
  SNAPSHOT,
} from "./fixtures/snapshots.ts";
const { basename, join } = path;

afterEach(removeScratch);

const RESERVE = join(import.meta.dirname, "fixtures", "reserve.ts");
const UNLOCK = join(import.meta.dirname, "fixtures", "unlock.ts");

async function firstLine(child: Subprocess<"ignore", "pipe", "inherit">) {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text.trim();
}

function writer(
  parent: string,
  input: { index: number; ceiling: number; start: string; hold: boolean },
) {
  return Bun.spawn(
    [
      process.execPath,
      RESERVE,
      parent,
      commitId(input.index),
      String(SNAPSHOT),
      String(input.ceiling),
      input.start,
      input.hold ? "hold" : "once",
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit", windowsHide: true },
  );
}

async function claimWithSix() {
  const root = await scratch();
  const parent = join(root, "v1", "a".repeat(64));
  for (let index = 0; index < 6; index++) await published(parent, SNAPSHOT);
  return { root, parent };
}

test("writers in separate processes never publish past the ceiling together", async () => {
  const { root, parent } = await claimWithSix();
  const ceiling = ceilingBytes("proposal", CLAIM);
  const start = join(root, "start");
  const writers = Array.from({ length: 16 }, (_, index) =>
    writer(parent, { index, ceiling, start, hold: false }),
  );
  await Bun.write(start, "");
  const verdicts = await Promise.all(
    writers.map(async (child) => {
      const verdict = await firstLine(child);
      expect(await child.exited).toBe(0);
      return verdict;
    }),
  );
  const admitted = verdicts.filter((verdict) => verdict === "admitted");
  expect(verdicts.filter((verdict) => verdict === "refused")).toHaveLength(
    16 - admitted.length,
  );
  expect(admitted.length).toBeLessThanOrEqual(6);
  const survey = await surveySnapshots(parent, SNAPSHOT);
  expect(survey.total).toBeLessThanOrEqual(ceiling);
  expect(await readdir(parent)).toHaveLength(6 + admitted.length);
});

test("a writer killed after reserving leaves a reservation counted until collection", async () => {
  const { root, parent } = await claimWithSix();
  const start = join(root, "start");
  await Bun.write(start, "");
  const child = writer(parent, {
    index: 1,
    ceiling: ceilingBytes("proposal", CLAIM),
    start,
    hold: true,
  });
  expect(await firstLine(child)).toBe("admitted");
  // Woodpecker cancels a superseded workflow with SIGKILL; no handler runs.
  child.kill("SIGKILL");
  await child.exited;
  const entries = await readdir(parent);
  const dead = entries.filter((name) => name.includes(".tmp-"));
  expect(dead).toHaveLength(1);
  // Nothing owns it, yet it holds a snapshot's share of the ceiling. Only the
  // collector reclaims it: it removes every in-progress copy under its
  // exclusive lock (homelab source-cache-gc.test.ts).
  expect(await surveySnapshots(parent, 0)).toEqual({
    total: 7 * SNAPSHOT,
    largest: SNAPSHOT,
  });
});

test("restating a reservation above the room left withdraws only that reservation", async () => {
  const { parent } = await claimWithSix();
  const ceiling = ceilingBytes("proposal", CLAIM);
  const estimated = await reserveSnapshot({
    parent,
    commit: commitId(1),
    bytes: 1,
    ceiling,
  });
  const neighbor = await reserveSnapshot({
    parent,
    commit: commitId(2),
    bytes: 4 * SNAPSHOT,
    ceiling,
  });
  if (estimated === undefined || neighbor === undefined)
    throw new Error("Both reservations fit before the restatement");
  expect(
    await resizeReservation({
      parent,
      temporary: estimated,
      // 6 + 4 + 3 snapshots exceed the 12 that fit under the ceiling.
      bytes: 3 * SNAPSHOT,
      ceiling,
    }),
  ).toBe(false);
  const entries = await readdir(parent);
  expect(entries).not.toContain(basename(estimated));
  expect(entries).toContain(basename(neighbor));
  expect(await surveySnapshots(parent, SNAPSHOT)).toEqual({
    total: 10 * SNAPSHOT,
    largest: 4 * SNAPSHOT,
  });
});

test("surveys hold while other writers withdraw between listing and reading", async () => {
  const { parent } = await claimWithSix();
  // A zero ceiling refuses every writer, so each creates, declares, counts
  // and withdraws its reservation while the surveys list the directory.
  const churn = Array.from({ length: 200 }, (_, index) =>
    reserveSnapshot({ parent, commit: commitId(index), bytes: 1, ceiling: 0 }),
  );
  const surveys = Array.from({ length: 200 }, () =>
    surveySnapshots(parent, SNAPSHOT),
  );
  const verdicts = await Promise.all(churn);
  expect(verdicts.every((verdict) => verdict === undefined)).toBe(true);
  for (const survey of await Promise.all(surveys))
    expect(survey.total).toBeGreaterThanOrEqual(6 * SNAPSHOT);
  expect(await readdir(parent)).toHaveLength(6);
});

test("a published snapshot without its manifest counts in full instead of failing every miss", async () => {
  const { parent } = await claimWithSix();
  const [first] = await readdir(parent);
  if (first === undefined) throw new Error("Missing snapshot");
  await rm(join(parent, first, "manifest.json"));
  expect(await surveySnapshots(parent, 2 * SNAPSHOT)).toEqual({
    total: 7 * SNAPSHOT,
    largest: 2 * SNAPSHOT,
  });
});

test.each([
  { marked: true, prepared: false, writer: false },
  { marked: false, prepared: false, writer: true },
  { marked: true, prepared: true, writer: true },
])(
  "train checkout writer lock with marker $marked and prepared seed $prepared",
  async ({ marked, prepared, writer: needsWriter }) => {
    const root = await scratch();
    const commit = commitId(1);
    const marker = {
      version: 1,
      commit,
      ...(marked
        ? { trainPack: { pack: commitId(2), shallow: [commitId(3)] } }
        : {}),
    };
    await Bun.write(join(root, ".ci-golden"), JSON.stringify(marker));
    const script = join(import.meta.dirname, "../../src/checkout/checkout.sh");
    // Report which path reaches the helper without needing Linux flock or
    // invoking the real network checkout. Exercise the actual shell branches.
    const run = Bun.spawnSync(
      [
        "bash",
        "-c",
        'flock() { :; }; exec() { if [[ $# == 0 ]]; then return 0; fi; echo "${CI_SOURCE_COMMIT_LOCK_FD:-read}"; exit 0; }; source "$0"',
        script,
        root,
        root,
        commit,
      ],
      {
        cwd: root,
        env: {
          PATH: Bun.env["PATH"],
          CI_SOURCE_COMPACT: "train",
          CI_PREPARED_PROFILE: prepared ? "verify" : "",
        },
        windowsHide: true,
      },
    );
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    expect(run.stdout.toString().trim()).toBe(needsWriter ? "9" : "read");
  },
);

// checkout.sh's lock protocol is util-linux flock(1), which the CI image and
// the extension image install; macOS ships no flock command.
test.runIf(process.platform === "linux")(
  "the helper's release frees checkout.sh's descriptor-9 lock while it keeps running",
  async () => {
    const root = await scratch();
    for (const mode of ["hold", "release"] as const) {
      const lock = join(root, `${mode}.lock`);
      const helper = Bun.spawn(
        [
          "bash",
          "-c",
          'exec 9>"$1"; flock --exclusive 9; export CI_SOURCE_COMMIT_LOCK_FD=9; exec "$2" "$3" "$4"',
          "checkout.sh",
          lock,
          process.execPath,
          UNLOCK,
          mode,
        ],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "inherit",
          windowsHide: true,
        },
      );
      expect(await firstLine(helper)).toBe("ready");
      const waiter = Bun.spawnSync(["flock", "--nonblock", lock, "true"], {
        windowsHide: true,
      });
      expect(waiter.exitCode).toBe(mode === "release" ? 0 : 1);
      helper.kill();
      await helper.exited;
    }
  },
);
