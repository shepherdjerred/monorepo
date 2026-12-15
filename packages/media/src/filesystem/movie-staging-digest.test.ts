import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  advanceMovieStagingDigest,
  MovieStagingDigestStateSchema,
  snapshotMovieStagingDigestFile,
} from "./movie-staging-digest.ts";
import { FileOperationConflict } from "./operations-types.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function checkpoint() {
  return Promise.resolve();
}

function readPersistedDigestState(raw: string) {
  return MovieStagingDigestStateSchema.parse(JSON.parse(raw));
}

async function fixture() {
  const directory = await realpath(
    await mkdtemp(path.join(tmpdir(), "media-staging-digest-")),
  );
  directories.push(directory);
  const stage = path.join(directory, "stage");
  await mkdir(stage);
  const partial = path.join(stage, "movie.partial");
  const bytes = Uint8Array.from(
    { length: 197 },
    (_, index) => (index * 13) % 256,
  );
  await writeFile(partial, bytes);
  return {
    bytes,
    directory,
    partial,
    stage,
    input: {
      path: partial,
      checksum: createHash("sha256").update(bytes).digest("hex"),
      expected: await snapshotMovieStagingDigestFile(partial),
      checkpoint,
      state: undefined,
    },
  };
}

it("resumes a serialized SHA-256 checkpoint after a window is interrupted", async () => {
  const f = await fixture();
  const input = { ...f.input, chunkBytes: 71 };
  const first = await advanceMovieStagingDigest(input);
  expect(first.state).toMatchObject({ status: "hashing", offsetBytes: "71" });
  const state = readPersistedDigestState(JSON.stringify(first.state));
  const interruption = new Error("activity lost authority");
  const interrupted = vi
    .fn(checkpoint)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(interruption);
  await expect(
    advanceMovieStagingDigest({ ...input, state, checkpoint: interrupted }),
  ).rejects.toBe(interruption);
  const next = await advanceMovieStagingDigest({ ...input, state });
  expect(next.state).toMatchObject({ status: "hashing", offsetBytes: "142" });

  const final = await advanceMovieStagingDigest({
    ...input,
    state: readPersistedDigestState(JSON.stringify(next.state)),
  });
  const native = await lstat(f.partial, { bigint: true });
  expect(final).toMatchObject({
    status: "verified",
    proof: {
      sha256: input.checksum,
      sizeBytes: String(f.bytes.length),
      dev: native.dev,
      ino: native.ino,
      mtimeNs: native.mtimeNs,
      ctimeNs: native.ctimeNs,
      target: f.partial,
    },
  });
  const check = vi.fn(checkpoint);
  expect(
    await advanceMovieStagingDigest({
      ...input,
      state: readPersistedDigestState(JSON.stringify(final.state)),
      checkpoint: check,
    }),
  ).toEqual(final);
  expect(check).toHaveBeenCalledTimes(2);
});

it("rehashes a 4.12 checkpoint in bounded windows and keeps verified receipts at v1", async () => {
  const f = await fixture();
  const input = { ...f.input, chunkBytes: 71 };
  const legacy = readPersistedDigestState(
    JSON.stringify({
      schemaVersion: 1,
      path: input.path,
      expected: input.expected,
      checksum: input.checksum,
      status: "hashing",
      offsetBytes: "142",
      // hash-wasm 4.12.0 save() after the first 142 synthetic fixture bytes.
      sha256State:
        "jBjdlICNmqe0wc7b6PUCDxwpAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACOAAAAAAAAALjPT9d3fM/fgnXOijQqfXdk8jINGJrWuChyvnlCdojoIAAAAAAAAAA=",
    }),
  );
  const first = await advanceMovieStagingDigest({ ...input, state: legacy });
  expect(first.state).toMatchObject({
    schemaVersion: 2,
    status: "hashing",
    offsetBytes: "71",
  });
  const second = await advanceMovieStagingDigest({
    ...input,
    state: first.state,
  });
  expect(second.state).toMatchObject({
    schemaVersion: 2,
    status: "hashing",
    offsetBytes: "142",
  });
  const final = await advanceMovieStagingDigest({
    ...input,
    state: second.state,
  });
  expect(final.state).toMatchObject({
    schemaVersion: 1,
    status: "verified",
    sha256: input.checksum,
  });
});

it("rejects a changed path, checksum, or hash checkpoint format", async () => {
  const f = await fixture();
  const first = await advanceMovieStagingDigest({ ...f.input, chunkBytes: 71 });
  if (first.status !== "checkpoint") {
    throw new Error("Expected a hash checkpoint");
  }
  await expect(
    advanceMovieStagingDigest({
      ...f.input,
      checksum: "1".repeat(64),
      state: first.state,
    }),
  ).rejects.toThrow("Staged digest receipt changed");
  await expect(
    advanceMovieStagingDigest({
      ...f.input,
      path: path.join(f.stage, "other.partial"),
      state: first.state,
    }),
  ).rejects.toThrow("Staged digest receipt changed");
  await expect(
    advanceMovieStagingDigest({
      ...f.input,
      state: { ...first.state, sha256State: "AA==" },
    }),
  ).rejects.toThrow("Invalid staged SHA-256 checkpoint");
  await expect(
    advanceMovieStagingDigest({
      ...f.input,
      state: { ...first.state, schemaVersion: 1 },
    }),
  ).rejects.toThrow("Invalid staged SHA-256 checkpoint");
});

it("persists the measured SHA-256 when there is no expected checksum", async () => {
  const f = await fixture();
  const input = { ...f.input, checksum: null };
  const first = await advanceMovieStagingDigest({ ...input, chunkBytes: 71 });
  const measured = await advanceMovieStagingDigest({
    ...input,
    state: readPersistedDigestState(JSON.stringify(first.state)),
  });
  expect(measured).toMatchObject({
    status: "verified",
    state: { checksum: null, sha256: f.input.checksum },
    proof: { sha256: f.input.checksum },
  });
  expect(
    await advanceMovieStagingDigest({
      ...input,
      state: readPersistedDigestState(JSON.stringify(measured.state)),
    }),
  ).toEqual(measured);
  await expect(
    advanceMovieStagingDigest({ ...f.input, state: measured.state }),
  ).rejects.toThrow("Staged digest receipt changed");
});

it("rejects byte and inode replacements even though a completed receipt exists", async () => {
  const f = await fixture();
  await expect(
    advanceMovieStagingDigest({ ...f.input, checksum: "2".repeat(64) }),
  ).rejects.toThrow("Staged content checksum changed");
  const result = await advanceMovieStagingDigest(f.input);
  expect(result.status).toBe("verified");

  const replacement = path.join(f.stage, "replacement");
  await writeFile(replacement, f.bytes);
  await rename(replacement, f.partial);
  await expect(
    advanceMovieStagingDigest({ ...f.input, state: result.state }),
  ).rejects.toThrow(FileOperationConflict);
});

it("rejects native directory replacement when the exact underlying file is still present", async () => {
  const f = await fixture();
  const spare = path.join(f.directory, "spare");
  await mkdir(spare);
  await link(f.partial, path.join(spare, path.basename(f.partial)));
  const expected = await snapshotMovieStagingDigestFile(f.partial);
  const first = await advanceMovieStagingDigest({
    ...f.input,
    expected,
    chunkBytes: 71,
  });
  await rename(f.stage, path.join(f.directory, "previous"));
  await rename(spare, f.stage);
  const current = await lstat(f.partial, { bigint: true });
  expect(current.ino.toString()).toBe(expected.inode);
  expect(current.ctimeNs.toString()).toBe(expected.ctimeNs);
  await expect(
    advanceMovieStagingDigest({ ...f.input, expected, state: first.state }),
  ).rejects.toThrow("Staged digest path identity changed");
});

it("rejects a file changed after reading and a symlink to otherwise valid bytes", async () => {
  const f = await fixture();
  const change = vi
    .fn(checkpoint)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async () => {
      await writeFile(f.partial, "changed");
    });
  await expect(
    advanceMovieStagingDigest({ ...f.input, checkpoint: change }),
  ).rejects.toThrow("Staged digest file identity changed");

  const alias = path.join(f.stage, "alias");
  await symlink(f.partial, alias);
  await expect(snapshotMovieStagingDigestFile(alias)).rejects.toThrow(
    FileOperationConflict,
  );
});
