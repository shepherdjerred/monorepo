import {
  appendFile,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  advanceMovieStagingCopy,
  movieStagingPartialPath,
  MovieStagingCopyStateSchema,
  snapshotMovieStagingCopyFile,
  type MovieStagingCopyState,
} from "./movie-staging-copy.ts";
import { assertExclusiveCopyReceipt } from "./verification.ts";

const CONTENT = "abcdefghijkl";
const temporaryRoots: string[] = [];

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(
    path.join(await realpath(tmpdir()), "media-movie-copy-"),
  );
  temporaryRoots.push(root);
  const source = path.join(root, "source.mkv");
  const staged = path.join(root, "staged.mkv");
  await writeFile(source, CONTENT);
  let journal: string | undefined;
  function state() {
    return journal === undefined
      ? undefined
      : MovieStagingCopyStateSchema.parse(JSON.parse(journal));
  }
  function copying() {
    const copy = state();
    if (copy?.phase !== "copying") {
      throw new Error("Expected committed ownership");
    }
    return copy;
  }
  function partialPath() {
    return movieStagingPartialPath(staged, copying().scratchId);
  }
  async function advance(
    interruptPersist?: (next: MovieStagingCopyState) => void,
    checkpoint = async () => {
      /* Each cold invocation installs an independently parsed journal snapshot. */
    },
  ) {
    return await advanceMovieStagingCopy({
      source,
      staged,
      state: state(),
      chunkBytes: 4,
      minimumFreeBytes: 0,
      checkpoint,
      beforeEffect: () => {
        /* The tests control interruptions at the persistence and checkpoint boundaries. */
      },
      persist: async (next) => {
        interruptPersist?.(next);
        journal = JSON.stringify(next);
      },
    });
  }
  return { source, staged, state, copying, partialPath, advance };
}

it("checkpoints at byte boundaries and completes against the same inode while leaving a legacy partial alone", async () => {
  const run = await fixture();
  const legacy = `${run.staged}.partial`;
  await writeFile(legacy, "unowned partial");
  await expect(run.advance()).resolves.toEqual({ status: "checkpoint" });
  const first = run.copying().partial;
  expect(first.sizeBytes).toBe("4");
  expect(await readFile(run.partialPath(), "utf8")).toBe("abcd");
  await expect(run.advance()).resolves.toEqual({ status: "checkpoint" });
  expect(run.copying().partial).toMatchObject({
    inode: first.inode,
    sizeBytes: "8",
  });
  const finished = await run.advance();
  if (finished.status !== "copied") {
    throw new Error("Expected the final copy receipt");
  }
  await assertExclusiveCopyReceipt(
    run.source,
    finished.partialPath,
    finished.receipt,
  );
  expect(finished.receipt.partial).toMatchObject({
    inode: first.inode,
    sizeBytes: "12",
  });
  expect(await readFile(finished.partialPath, "utf8")).toBe(CONTENT);
  expect(await readFile(legacy, "utf8")).toBe("unowned partial");
  await expect(run.advance()).resolves.toEqual(finished);
});

it("reconciles a synced but unacknowledged append without rewriting it", async () => {
  const run = await fixture();
  await expect(
    run.advance((next) => {
      if (
        next.phase === "copying" &&
        next.appendEnd === undefined &&
        next.partial.sizeBytes === "4"
      ) {
        throw new Error("worker stopped before acknowledgment");
      }
    }),
  ).rejects.toThrow("worker stopped before acknowledgment");
  expect(run.copying()).toMatchObject({
    appendEnd: 4,
    partial: { sizeBytes: "0" },
  });
  const existing = await snapshotMovieStagingCopyFile(run.partialPath());
  expect(existing.sizeBytes).toBe("4");
  await expect(run.advance()).resolves.toEqual({ status: "checkpoint" });
  expect(run.copying().partial).toEqual(existing);
  expect(run.copying().appendEnd).toBeUndefined();
  expect(await snapshotMovieStagingCopyFile(run.partialPath())).toEqual(
    existing,
  );
});

it.each([
  { tail: "ef", error: undefined },
  { tail: "ez", error: "differs from its source" },
  { tail: "efghi", error: "unexpected tail" },
])(
  "validates the pending append tail $tail before acknowledging it",
  async ({ tail, error }) => {
    const run = await fixture();
    await run.advance();
    await expect(
      run.advance(undefined, async () => {
        throw new Error("worker stopped after append intent");
      }),
    ).rejects.toThrow("worker stopped after append intent");
    expect(run.copying()).toMatchObject({
      appendEnd: 8,
      partial: { sizeBytes: "4" },
    });
    await appendFile(run.partialPath(), tail);
    if (error === undefined) {
      await expect(run.advance()).resolves.toEqual({ status: "checkpoint" });
      expect(run.copying()).toMatchObject({ partial: { sizeBytes: "6" } });
      expect(run.copying().appendEnd).toBeUndefined();
    } else {
      await expect(run.advance()).rejects.toThrow(error);
      expect(run.copying()).toMatchObject({
        appendEnd: 8,
        partial: { sizeBytes: "4" },
      });
    }
    expect(await readFile(run.partialPath(), "utf8")).toBe(`abcd${tail}`);
  },
);

it("rotates an allocation left unacknowledged and preserves the unknown inode", async () => {
  const run = await fixture();
  await expect(
    run.advance((next) => {
      if (next.phase === "copying") {
        throw new Error("worker stopped before ownership acknowledgment");
      }
    }),
  ).rejects.toThrow("worker stopped before ownership acknowledgment");
  const allocation = run.state();
  expect(allocation?.phase).toBe("allocating");
  if (allocation === undefined) {
    throw new Error("Expected a written allocation intent");
  }
  const stranded = movieStagingPartialPath(run.staged, allocation.scratchId);
  const original = await snapshotMovieStagingCopyFile(stranded);
  await expect(run.advance()).resolves.toEqual({ status: "checkpoint" });
  expect(run.copying().scratchId).not.toBe(allocation.scratchId);
  expect(await snapshotMovieStagingCopyFile(stranded)).toEqual(original);
  expect(await readFile(run.partialPath(), "utf8")).toBe("abcd");
});

it.each(["source", "partial"])(
  "rejects replacing the %s with an identical file",
  async (file) => {
    const run = await fixture();
    await run.advance();
    const original = file === "source" ? run.source : run.partialPath();
    await rename(original, `${original}.original`);
    await writeFile(original, await readFile(`${original}.original`));
    await expect(run.advance()).rejects.toThrow(
      /identity changed|snapshot changed/u,
    );
    expect(run.copying().partial.sizeBytes).toBe("4");
    expect(await readFile(run.partialPath(), "utf8")).toBe("abcd");
  },
);
