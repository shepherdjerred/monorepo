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
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ContentProof } from "#filesystem/content-proof.ts";
import { FileOperations } from "#filesystem/operations.ts";
import {
  FileOperationConflict,
  ManifestSchema,
} from "#filesystem/operations-types.ts";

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
  expect(raw).toBe(JSON.stringify(ManifestSchema.parse(staged)));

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
