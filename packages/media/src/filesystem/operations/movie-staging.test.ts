import { createHash } from "node:crypto";
import type * as FsPromises from "node:fs/promises";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ContentProof } from "#filesystem/content-proof.ts";
import type * as StagingDigest from "#filesystem/movie-staging-digest.ts";
import {
  advanceMovieStagingDigest,
  snapshotMovieStagingDigestFile,
} from "#filesystem/movie-staging-digest.ts";
import { FileOperations } from "#filesystem/operations.ts";
import {
  FileOperationConflict,
  ManifestSchema,
} from "#filesystem/operations-types.ts";
import {
  MovieStagingCheckpoint,
  MovieStagingJournalSchema,
} from "./movie-staging.ts";

const digestWindows = vi.hoisted(
  (): { trace?: { path: string; offset: string }[] | undefined } => ({}),
);
vi.mock("#filesystem/movie-staging-digest.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof StagingDigest>();
  return {
    ...actual,
    advanceMovieStagingDigest: (
      input: Parameters<typeof actual.advanceMovieStagingDigest>[0],
    ) => {
      if (digestWindows.trace === undefined) {
        return actual.advanceMovieStagingDigest(input);
      }
      if (input.state?.status !== "verified") {
        digestWindows.trace.push({
          path: input.path,
          offset: input.state?.offsetBytes ?? "0",
        });
      }
      return actual.advanceMovieStagingDigest({ ...input, chunkBytes: 16 });
    },
  };
});

const linkObservation = vi.hoisted(
  (): { interruption: { target: string; error: Error } | undefined } => ({
    interruption: undefined,
  }),
);
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      await actual.link(...args);
      const interruption = linkObservation.interruption;
      if (interruption?.target === args[1]) {
        throw interruption.error;
      }
    },
  };
});

const directories: string[] = [];
afterEach(async () => {
  linkObservation.interruption = undefined;
  digestWindows.trace = undefined;
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture() {
  const directory = await realpath(
    await mkdtemp(path.join(tmpdir(), "media-resumable-staging-")),
  );
  directories.push(directory);
  const roots = {
    downloads: path.join(directory, "downloads"),
    library: path.join(directory, "library"),
    control: path.join(directory, "control"),
  };
  for (const root of Object.values(roots)) {
    await mkdir(root);
  }
  const staging = path.join(roots.control, "staging");
  await mkdir(staging);
  const bytes = "Two independent reads of movie bytes";
  const input = {
    operationId: crypto.randomUUID(),
    downloadPath: "movie.mkv",
    libraryPath: "movie/movie.mkv",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await writeFile(path.join(roots.downloads, input.downloadPath), bytes);
  const options = { authorize: () => Promise.resolve(), minimumFreeBytes: 0 };
  return {
    roots,
    bytes,
    input,
    options,
    authority: {
      authorize: () => Promise.resolve(),
      beforeEffect: () => {
        /* Explicit native fixture authority. */
      },
    },
    staged: path.join(staging, input.operationId),
    library: path.join(roots.library, input.libraryPath),
    legacyPartial: path.join(staging, `${input.operationId}.partial`),
    journal: path.join(roots.control, "journal", `${input.operationId}.json`),
    async ownedScratch() {
      const entries = await readdir(staging);
      const scratch = entries.filter((name) =>
        name.startsWith(`${input.operationId}.partial-`),
      );
      if (scratch.length !== 1 || scratch[0] === undefined) {
        throw new Error("Expected exactly one private movie scratch file");
      }
      return path.join(staging, scratch[0]);
    },
  };
}

it.each(["exclusive link", "staged journal acknowledgment"])(
  "resumes a movie import interrupted after its %s while preserving the legacy partial",
  async (boundary) => {
    const f = await fixture();
    const legacyBytes = "Unowned partial from the legacy transfer";
    await writeFile(f.legacyPartial, legacyBytes);
    const legacy = await lstat(f.legacyPartial, { bigint: true });
    const interruption = new Error("Staging invocation expired");
    const first = new FileOperations(f.roots, {
      ...f.options,
      checkpoint: async (phase) => {
        if (
          phase === "staged" &&
          boundary === "staged journal acknowledgment"
        ) {
          throw interruption;
        }
      },
    });
    const prepared = await first.prepareMovieImport(f.input);
    const scratch = await f.ownedScratch();
    const scratchIdentity = await lstat(scratch, { bigint: true });
    const before = JSON.parse(await readFile(f.journal, "utf8"));
    expect(before).toMatchObject({
      phase: "prepared",
      movieStaging: { digest: { status: "verified", sha256: f.input.sha256 } },
    });
    if (boundary === "exclusive link") {
      linkObservation.interruption = { target: f.staged, error: interruption };
    }
    await expect(
      first.commitPreparedImport(prepared, f.authority),
    ).rejects.toBe(interruption);
    linkObservation.interruption = undefined;
    const stagedAfterInterruption = await lstat(f.staged, { bigint: true });
    expect(stagedAfterInterruption.ino).toBe(scratchIdentity.ino);
    if (boundary === "exclusive link") {
      const scratchAfterInterruption = await lstat(scratch, { bigint: true });
      expect(scratchAfterInterruption.ino).toBe(scratchIdentity.ino);
      expect(JSON.parse(await readFile(f.journal, "utf8"))).toEqual(before);
    }

    const retry = new FileOperations(f.roots, f.options);
    const resumed = await retry.prepareMovieImport(f.input);
    await expect(
      retry.commitPreparedImport(resumed, f.authority),
    ).resolves.toMatchObject({ phase: "staged" });
    await expect(access(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(f.library)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(f.staged, "utf8")).toBe(f.bytes);
    expect(await readFile(f.legacyPartial, "utf8")).toBe(legacyBytes);
    const legacyAfterRetry = await lstat(f.legacyPartial, { bigint: true });
    expect(legacyAfterRetry.ino).toBe(legacy.ino);

    const raw = await readFile(f.journal, "utf8");
    expect(raw).toBe(
      JSON.stringify({ ...ManifestSchema.parse(before), phase: "staged" }),
    );
    const cold = new FileOperations(f.roots, f.options);
    const rechecked = await cold.prepareMovieImport(f.input);
    await cold.commitPreparedImport(rechecked, f.authority);
    expect(await readFile(f.journal, "utf8")).toBe(raw);
  },
);

it("rechecks a staged movie after owned Plex exposure and blocks changed bytes", async () => {
  const f = await fixture();
  const previous = "Current Plex serving bytes";
  const input = {
    ...f.input,
    previousSha256: createHash("sha256").update(previous).digest("hex"),
  };
  await mkdir(path.dirname(f.library));
  await writeFile(f.library, previous);
  const files = new FileOperations(f.roots, f.options);
  const prepared = await files.prepareMovieImport(input);
  const staged = await files.commitPreparedImport(prepared, f.authority);
  const raw = await readFile(f.journal, "utf8");
  expect(raw).toBe(JSON.stringify(staged));

  const readback = new FileOperations(f.roots, f.options);
  const initiallyChecked = await readback.prepareMovieImport(input);
  await readback.commitPreparedImport(initiallyChecked, f.authority);
  const beforeExposure = await lstat(f.staged, { bigint: true });
  const aliasPath = "movie/movie - upgrade.mkv";
  const alias = path.join(f.roots.library, aliasPath);
  const proof = new ContentProof();
  await proof.capture(f.staged, f.options.authorize);
  await proof.capture(alias, f.options.authorize);
  proof.seal();
  const exposure = new FileOperations(f.roots, {
    ...f.options,
    contentProof: proof,
  });
  await exposure.exposeStagedImport(input, aliasPath);
  const afterExposure = await lstat(f.staged, { bigint: true });
  const visible = await lstat(alias, { bigint: true });
  expect(visible.ino).toBe(beforeExposure.ino);
  expect(afterExposure.nlink).toBe(2n);
  expect(afterExposure.ctimeNs).not.toBe(beforeExposure.ctimeNs);

  const retry = new FileOperations(f.roots, f.options);
  const rechecked = await retry.prepareMovieImport(input);
  await expect(
    retry.commitPreparedImport(rechecked, f.authority),
  ).resolves.toMatchObject({ phase: "staged", sha256: input.sha256 });
  expect(await readFile(f.staged, "utf8")).toBe(f.bytes);
  expect(await readFile(alias, "utf8")).toBe(f.bytes);
  expect(await readFile(f.journal, "utf8")).toBe(raw);

  const changed = `X${f.bytes.slice(1)}`;
  await writeFile(alias, changed);
  await expect(
    new FileOperations(f.roots, f.options).prepareMovieImport(input),
  ).rejects.toThrow("Staged movie checksum changed");
  expect(await readFile(f.staged, "utf8")).toBe(changed);
  expect(await readFile(f.library, "utf8")).toBe(previous);
  expect(await readFile(f.journal, "utf8")).toBe(raw);
});

it("preserves a foreign staged inode even when it has the expected movie bytes", async () => {
  const f = await fixture();
  const first = new FileOperations(f.roots, f.options);
  const prepared = await first.prepareMovieImport(f.input);
  const scratch = await f.ownedScratch();
  const raw = await readFile(f.journal, "utf8");
  await writeFile(f.staged, f.bytes);
  const foreign = await lstat(f.staged, { bigint: true });
  await expect(
    first.commitPreparedImport(prepared, f.authority),
  ).rejects.toBeInstanceOf(FileOperationConflict);
  await expect(
    new FileOperations(f.roots, f.options).prepareMovieImport(f.input),
  ).rejects.toThrow("Unacknowledged staged artifact requires recovery");
  const retained = await lstat(f.staged, { bigint: true });
  expect(retained.ino).toBe(foreign.ino);
  expect(await readFile(scratch, "utf8")).toBe(f.bytes);
  expect(await readFile(f.journal, "utf8")).toBe(raw);
});

const RemountFixtureJournal = ManifestSchema.extend({
  movieStaging: MovieStagingJournalSchema,
});

function readMovieJournal(raw: string) {
  return RemountFixtureJournal.parse(JSON.parse(raw));
}

const fixtureMtime = new Date("2020-01-01T00:00:00Z");

async function seedRemountFixture(remounted = true) {
  const f = await fixture();
  await new FileOperations(f.roots, f.options).prepareMovieImport(f.input);
  const scratch = await f.ownedScratch();
  const source = path.join(f.roots.downloads, f.input.downloadPath);
  await Promise.all([
    utimes(source, fixtureMtime, fixtureMtime),
    utimes(scratch, fixtureMtime, fixtureMtime),
  ]);
  const journal = readMovieJournal(await readFile(f.journal, "utf8"));
  const copy = journal.movieStaging.copy;
  if (copy?.phase !== "copying" || journal.movieStaging.receipt === undefined) {
    throw new Error("Expected a fully acknowledged private movie copy");
  }
  const priorSource = savedIdentity(
    await snapshotMovieStagingDigestFile(source),
    remounted,
  );
  const priorScratch = savedIdentity(
    await snapshotMovieStagingDigestFile(scratch),
    remounted,
  );
  const checkpoint = await advanceMovieStagingDigest({
    path: scratch,
    expected: await snapshotMovieStagingDigestFile(scratch),
    checksum: f.input.sha256,
    chunkBytes: 23,
    state: undefined,
    checkpoint: () => Promise.resolve(),
  });
  expect(checkpoint.state).toMatchObject({
    status: "hashing",
    offsetBytes: "23",
  });
  const before = JSON.stringify({
    ...journal,
    movieStaging: {
      copy: { ...copy, source: priorSource, partial: priorScratch },
      receipt: { schemaVersion: 1, source: priorSource, partial: priorScratch },
      digest: { ...checkpoint.state, expected: priorScratch },
    },
  });
  await writeFile(f.journal, before);
  return { ...f, source, scratch, before };
}

function savedIdentity(
  current: Awaited<ReturnType<typeof snapshotMovieStagingDigestFile>>,
  remounted: boolean,
) {
  return {
    ...current,
    ctimeNs: "0",
    ancestors: current.ancestors.map((ancestor) =>
      remounted && ancestor.path === path.parse(ancestor.path).root
        ? { ...ancestor, device: (BigInt(ancestor.device) + 1n).toString() }
        : ancestor,
    ),
  };
}

async function inodeOf(file: string) {
  const stat = await lstat(file, { bigint: true });
  return stat.ino;
}

it("starts both digest proofs again on a remount and resumes them without copying a new inode", async () => {
  const f = await seedRemountFixture();
  const inode = await inodeOf(f.scratch);
  const trace: { path: string; offset: string }[] = [];
  digestWindows.trace = trace;
  for (let window = 0; window < 4; window++) {
    const files = new FileOperations(f.roots, f.options);
    await expect(files.prepareMovieImport(f.input)).rejects.toBeInstanceOf(
      MovieStagingCheckpoint,
    );
    expect(await f.ownedScratch()).toBe(f.scratch);
    expect(await inodeOf(f.scratch)).toBe(inode);
    await expect(access(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
  }
  const retry = new FileOperations(f.roots, f.options);
  const prepared = await retry.prepareMovieImport(f.input);
  expect(trace).toEqual([
    { path: f.source, offset: "0" },
    { path: f.source, offset: "16" },
    { path: f.source, offset: "32" },
    { path: f.scratch, offset: "0" },
    { path: f.scratch, offset: "16" },
    { path: f.scratch, offset: "32" },
  ]);
  await expect(
    retry.commitPreparedImport(prepared, f.authority),
  ).resolves.toMatchObject({
    phase: "staged",
    sha256: f.input.sha256,
  });
  expect(await inodeOf(f.staged)).toBe(inode);
  expect(await readFile(f.staged, "utf8")).toBe(f.bytes);
  await expect(access(f.library)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["source", "scratch"] as const)(
  "refuses modified %s bytes after remount even when length, inode, and mtime match",
  async (target) => {
    const f = await seedRemountFixture();
    const changed = `X${f.bytes.slice(1)}`;
    await writeFile(f[target], changed);
    await utimes(f[target], fixtureMtime, fixtureMtime);
    await expect(
      new FileOperations(f.roots, f.options).prepareMovieImport(f.input),
    ).rejects.toThrow("Staged content checksum changed");
    expect(await readFile(f[target], "utf8")).toBe(changed);
    await expect(access(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("refuses a new scratch inode after a remount even when the bytes match", async () => {
  const f = await seedRemountFixture();
  const replacement = path.join(f.roots.control, "replacement");
  await writeFile(replacement, f.bytes);
  await utimes(replacement, fixtureMtime, fixtureMtime);
  await rename(replacement, f.scratch);
  const inode = await inodeOf(f.scratch);
  await expect(
    new FileOperations(f.roots, f.options).prepareMovieImport(f.input),
  ).rejects.toBeInstanceOf(FileOperationConflict);
  expect(await readFile(f.journal, "utf8")).toBe(f.before);
  expect(await inodeOf(f.scratch)).toBe(inode);
  await expect(access(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps refusing a ctime-only identity mismatch on the same mount", async () => {
  const f = await seedRemountFixture(false);
  await expect(
    new FileOperations(f.roots, f.options).prepareMovieImport(f.input),
  ).rejects.toBeInstanceOf(FileOperationConflict);
  expect(await readFile(f.journal, "utf8")).toBe(f.before);
  await expect(access(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
});
