import { afterEach, expect, test } from "vitest";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ContentProof } from "#filesystem/content-proof.ts";
import { FileOperations } from "#filesystem/operations.ts";
import type { FileOperationOptions } from "./options.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const allow = () => Promise.resolve();
const bytes = "Verified candidate bytes";
const previousBytes = "Previous Plex serving bytes";

async function fixture() {
  const directory = await realpath(
    await mkdtemp(path.join(tmpdir(), "media-overlap-")),
  );
  directories.push(directory);
  const roots = {
    downloads: path.join(directory, "downloads"),
    library: path.join(directory, "library"),
    control: path.join(directory, "control"),
  };
  await Promise.all(Object.values(roots).map((root) => mkdir(root)));
  const input = {
    operationId: "overlap-candidate",
    downloadPath: "new.mkv",
    libraryPath: "movie.mkv",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    previousSha256: createHash("sha256").update(previousBytes).digest("hex"),
  };
  const aliasPath = "movie - upgrade.mkv";
  const original = path.join(roots.library, input.libraryPath);
  const source = path.join(roots.downloads, input.downloadPath);
  await writeFile(original, previousBytes);
  await writeFile(source, bytes);
  const stagedFiles = new FileOperations(roots, {
    authorize: allow,
    minimumFreeBytes: 0,
  });
  const prepared = await stagedFiles.prepareImport(input);
  const signal = new AbortController().signal;
  await stagedFiles.commitPreparedImport(prepared, {
    authorize: allow,
    beforeEffect: () => signal.throwIfAborted(),
  });
  const staged = path.join(roots.control, "staging", input.operationId);
  const target = path.join(roots.library, aliasPath);
  const journal = path.join(
    roots.control,
    "journal",
    `${input.operationId}.json`,
  );
  async function files(
    options: Partial<FileOperationOptions> = {},
    reference = staged,
  ) {
    const contentProof = new ContentProof();
    for (const absolute of [reference, target])
      await contentProof.capture(absolute, allow);
    contentProof.seal();
    return new FileOperations(roots, {
      authorize: allow,
      contentProof,
      ...options,
    });
  }
  return {
    input,
    aliasPath,
    roots,
    files,
    stagedFiles,
    staged,
    target,
    original,
    journal,
  };
}

test("exposure is a same-inode hardlink and retry leaves the staging journal literal", async () => {
  const f = await fixture();
  const raw = await readFile(f.journal, "utf8");
  const journalIdentity = await lstat(f.journal, { bigint: true });
  const stagingIdentity = await lstat(f.staged, { bigint: true });
  const files = await f.files();
  await files.exposeStagedImport(f.input, f.aliasPath);
  const fresh = await f.files();
  await fresh.exposeStagedImport(f.input, f.aliasPath);
  const target = await lstat(f.target, { bigint: true });
  expect(target).toMatchObject({
    ino: stagingIdentity.ino,
    dev: stagingIdentity.dev,
    nlink: 2n,
  });
  expect(await readFile(f.target, "utf8")).toBe(bytes);
  expect(await readFile(f.journal, "utf8")).toBe(raw);
  expect(await lstat(f.journal, { bigint: true })).toMatchObject({
    ino: journalIdentity.ino,
    ctimeNs: journalIdentity.ctimeNs,
  });
  expect(await readFile(f.original, "utf8")).toBe(
    "Previous Plex serving bytes",
  );

  await fresh.abortStagedImportExposure(f.input, f.aliasPath);
  await fresh.abortStagedImportExposure(f.input, f.aliasPath);
  await expect(lstat(f.target)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await lstat(f.staged, { bigint: true })).toMatchObject({
    ino: stagingIdentity.ino,
    nlink: 1n,
  });
  expect(await readFile(f.staged, "utf8")).toBe(bytes);
  expect(await readFile(f.journal, "utf8")).toBe(raw);
  expect(await readFile(f.original, "utf8")).toBe(
    "Previous Plex serving bytes",
  );
});

test("abort before exposure validates the staged source and original descriptor", async () => {
  const f = await fixture();
  const files = await f.files();
  await files.abortStagedImportExposure(f.input, f.aliasPath);
  await expect(
    files.abortStagedImportExposure(
      { ...f.input, downloadPath: "unrelated.mkv" },
      f.aliasPath,
    ),
  ).rejects.toThrow("Publication journal descriptor changed");
  await unlink(f.staged);
  const unstaged = await f.files();
  await expect(
    unstaged.abortStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("Verified media file is missing");
  await expect(lstat(f.target)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a foreign file with the exact candidate bytes is never touched", async () => {
  const f = await fixture();
  await writeFile(f.target, bytes);
  const before = await lstat(f.target, { bigint: true });
  const files = await f.files();
  await expect(files.exposeStagedImport(f.input, f.aliasPath)).rejects.toThrow(
    "foreign file",
  );
  await expect(
    files.abortStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("foreign file");
  expect(await lstat(f.target, { bigint: true })).toMatchObject({
    ino: before.ino,
    ctimeNs: before.ctimeNs,
  });
  expect(await readFile(f.target, "utf8")).toBe(bytes);
});

test("a symlink at the final path is never resolved or removed", async () => {
  const f = await fixture();
  const files = await f.files();
  await symlink(f.original, f.target);
  await expect(files.exposeStagedImport(f.input, f.aliasPath)).rejects.toThrow(
    "Unexpected media path type",
  );
  await expect(
    files.abortStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("Unexpected media path type");
  const visible = await lstat(f.target);
  expect(visible.isSymbolicLink()).toBe(true);
  expect(await readFile(f.original, "utf8")).toBe(
    "Previous Plex serving bytes",
  );
});

test("same-byte staging replacement during authorization cannot be exposed", async () => {
  const f = await fixture();
  const replacement = `${f.staged}.foreign`;
  await writeFile(replacement, bytes);
  const files = await f.files({
    authorize: () => rename(replacement, f.staged),
  });
  await expect(files.exposeStagedImport(f.input, f.aliasPath)).rejects.toThrow(
    "identity changed",
  );
  await expect(lstat(f.target)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a concurrent replacement of the staged journal protects abort", async () => {
  const f = await fixture();
  const files = await f.files();
  await files.exposeStagedImport(f.input, f.aliasPath);
  const raw = await readFile(f.journal, "utf8");
  const foreign = `${f.journal}.foreign`;
  await writeFile(foreign, raw);
  const replaced = await f.files({
    authorize: () => rename(foreign, f.journal),
  });
  await expect(
    replaced.abortStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("Publication journal identity changed");
  expect(await readFile(f.target, "utf8")).toBe(bytes);
  expect(await readFile(f.staged, "utf8")).toBe(bytes);
});

test("a candidate that lost its invocation authority stays hidden", async () => {
  const f = await fixture();
  let expired = false;
  const files = await f.files({
    authorize: () => {
      expired = true;
      return Promise.resolve();
    },
    beforeEffect: () => {
      if (expired) throw new Error("Original invocation expired");
    },
  });
  await expect(files.exposeStagedImport(f.input, f.aliasPath)).rejects.toThrow(
    "Original invocation expired",
  );
  await expect(lstat(f.target)).rejects.toMatchObject({ code: "ENOENT" });
});

test("retirement removes only the verified alias after exact same-path publication", async () => {
  const f = await fixture();
  const exposed = await f.files();
  await exposed.exposeStagedImport(f.input, f.aliasPath);
  const before = await f.files({}, f.original);
  await expect(
    before.retireStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("Publication journal descriptor changed");
  const staged = await lstat(f.staged, { bigint: true });
  await f.stagedFiles.importFile(f.input);
  const raw = await readFile(f.journal, "utf8");
  const files = await f.files({}, f.original);
  await expect(
    files.retireStagedImportExposure(f.input, "MoViE.mkv"),
  ).rejects.toThrow("Plex exposure requires a distinct visible alias");
  await files.retireStagedImportExposure(f.input, f.aliasPath);
  await files.retireStagedImportExposure(f.input, f.aliasPath);
  await expect(lstat(f.target)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(f.staged)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await lstat(f.original, { bigint: true })).toMatchObject({
    ino: staged.ino,
    nlink: 1n,
  });
  expect(await readFile(f.original, "utf8")).toBe(bytes);
  expect(await readFile(f.journal, "utf8")).toBe(raw);
  const rollback = path.join(f.roots.control, "rollback", f.input.operationId);
  expect(await readFile(rollback, "utf8")).toBe(previousBytes);
});

test("retirement refuses an independently replaced alias with identical bytes", async () => {
  const f = await fixture();
  const exposed = await f.files();
  await exposed.exposeStagedImport(f.input, f.aliasPath);
  await f.stagedFiles.importFile(f.input);
  await unlink(f.target);
  await writeFile(f.target, bytes);
  const files = await f.files({}, f.original);
  await expect(
    files.retireStagedImportExposure(f.input, f.aliasPath),
  ).rejects.toThrow("foreign file");
  expect(await readFile(f.target, "utf8")).toBe(bytes);
  expect(await readFile(f.original, "utf8")).toBe(bytes);
});
