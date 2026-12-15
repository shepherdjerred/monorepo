import { constants, open, type FileHandle } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { createSHA256, type IHasher } from "hash-wasm";
import { z } from "zod";
import { snapshotMovieStagingCopyFile } from "./movie-staging-copy.ts";
import { DigestSchema, FileOperationConflict } from "./operations-types.ts";
import {
  ExclusiveCopyReceiptSchema,
  type VerifiedFileProof,
} from "./verification.ts";

const FileIdentitySchema = ExclusiveCopyReceiptSchema.shape.partial;
type FileIdentity = z.infer<typeof FileIdentitySchema>;
type NativeStat = Pick<
  VerifiedFileProof,
  "dev" | "ino" | "mtimeNs" | "ctimeNs"
> & {
  isFile: () => boolean;
  size: bigint;
};
const StagingDigestBinding = {
  path: z.string().min(1).max(4096),
  expected: FileIdentitySchema,
  checksum: DigestSchema.nullable(),
};
export const VerifiedMovieStagingDigestStateSchema = z.strictObject({
  ...StagingDigestBinding,
  schemaVersion: z.literal(1),
  status: z.literal("verified"),
  sha256: DigestSchema,
});
export const MovieStagingDigestStateSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...StagingDigestBinding,
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    status: z.literal("hashing"),
    offsetBytes: z
      .string()
      .regex(/^[1-9]\d*$/u)
      .max(16),
    // Saved state may contain input bytes. Keep it in the private journal.
    sha256State: z.base64().min(1).max(256),
  }),
  VerifiedMovieStagingDigestStateSchema,
]);
export type MovieStagingDigestState = z.infer<
  typeof MovieStagingDigestStateSchema
>;

type DigestInput = {
  path: string;
  expected: FileIdentity;
  checksum: string | null;
  state: MovieStagingDigestState | undefined;
  checkpoint: () => Promise<void>;
  chunkBytes?: number;
};
type DigestResult =
  | {
      status: "checkpoint";
      state: Extract<MovieStagingDigestState, { status: "hashing" }>;
    }
  | {
      status: "verified";
      state: Extract<MovieStagingDigestState, { status: "verified" }>;
      proof: VerifiedFileProof;
    };

export const MOVIE_DIGEST_WINDOW_BYTES = 512 * 1024 * 1024;
const ReadBufferBytes = 1024 * 1024;
// hash-wasm 4.12.0 save() includes a four-byte implementation ID.
const LegacySha256StateBytes = 116;
const LegacySha256ImplementationId = 0x8c_18_dd_94;

/** Snapshot the staged pathname and exact regular inode through a pinned descriptor. */
export async function snapshotMovieStagingDigestFile(
  path: string,
): Promise<FileIdentity> {
  const expected = await snapshotMovieStagingCopyFile(path);
  const handle = await openStagedFile(path);
  try {
    await assertDigestWindow(handle, path, expected);
    return expected;
  } finally {
    await handle.close();
  }
}

/** Independently hash one bounded window of a pinned staged file. */
export async function advanceMovieStagingDigest({
  path,
  expected,
  checksum,
  state,
  checkpoint,
  chunkBytes = MOVIE_DIGEST_WINDOW_BYTES,
}: DigestInput): Promise<DigestResult> {
  if (checksum !== null) {
    DigestSchema.parse(checksum);
  }
  if (
    state !== undefined &&
    (state.path !== path ||
      state.checksum !== checksum ||
      !isDeepStrictEqual(state.expected, expected))
  ) {
    throw new FileOperationConflict("Staged digest receipt changed");
  }
  const range = digestRange(expected, state, chunkBytes);

  await checkpoint();
  await assertDigestPath(path, expected);
  const handle = await openStagedFile(path);
  try {
    const native = await handle.stat({ bigint: true });
    assertDigestFile(native, expected);
    const binding = { path, expected, checksum };
    let sha256: string;
    if (state?.status === "verified") {
      sha256 = state.sha256;
    } else {
      const hash = await loadStagedDigest(
        range.offset === 0 ? undefined : state,
      );
      await hashWindow(handle, hash, range, checkpoint);
      if (range.end < range.size) {
        await checkpoint();
        await assertDigestWindow(handle, path, expected);
        return {
          status: "checkpoint",
          state: {
            ...binding,
            schemaVersion: 2,
            status: "hashing",
            offsetBytes: String(range.end),
            sha256State: Buffer.from(hash.save()).toString("base64"),
          },
        };
      }
      sha256 = hash.digest("hex");
    }
    if (checksum !== null && sha256 !== checksum) {
      throw new FileOperationConflict("Staged content checksum changed");
    }
    await checkpoint();
    await assertDigestWindow(handle, path, expected);
    return {
      status: "verified",
      state: { ...binding, schemaVersion: 1, status: "verified", sha256 },
      proof: Object.freeze({
        target: path,
        libraryPath: path,
        sha256,
        sizeBytes: native.size.toString(),
        dev: native.dev,
        ino: native.ino,
        mtimeNs: native.mtimeNs,
        ctimeNs: native.ctimeNs,
      }),
    };
  } finally {
    await handle.close();
  }
}

function digestRange(
  expected: FileIdentity,
  state: MovieStagingDigestState | undefined,
  chunkBytes: number,
) {
  if (
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes < 1 ||
    chunkBytes > MOVIE_DIGEST_WINDOW_BYTES
  ) {
    throw new FileOperationConflict("Invalid staged digest window size");
  }
  const size = Number(expected.sizeBytes);
  const offset = state?.status === "hashing" ? Number(state.offsetBytes) : 0;
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    !Number.isSafeInteger(offset) ||
    (state?.status === "hashing" && (offset < 1 || offset >= size))
  ) {
    throw new FileOperationConflict(
      "Invalid staged digest file size or offset",
    );
  }
  // hash-wasm 4.13 cannot resume a 4.12 digest. Validate the old receipt
  // before restarting from the same pinned file, one bounded window at a time.
  if (state?.status === "hashing" && state.schemaVersion === 1) {
    const saved = Buffer.from(state.sha256State, "base64");
    if (
      saved.length !== LegacySha256StateBytes ||
      saved.readUInt32BE(0) !== LegacySha256ImplementationId
    ) {
      throw new FileOperationConflict("Invalid staged SHA-256 checkpoint");
    }
    return { size, offset: 0, end: Math.min(size, chunkBytes) };
  }
  return { size, offset, end: Math.min(size, offset + chunkBytes) };
}

function openStagedFile(path: string): Promise<FileHandle> {
  return open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
}

async function loadStagedDigest(
  state: Extract<MovieStagingDigestState, { status: "hashing" }> | undefined,
): Promise<IHasher> {
  const hash = await createSHA256();
  if (state === undefined) {
    return hash;
  }
  try {
    return hash.load(Buffer.from(state.sha256State, "base64"));
  } catch {
    throw new FileOperationConflict("Invalid staged SHA-256 checkpoint");
  }
}

async function hashWindow(
  handle: FileHandle,
  hash: IHasher,
  { offset, end }: { offset: number; end: number },
  checkpoint: DigestInput["checkpoint"],
): Promise<void> {
  const buffer = new Uint8Array(Math.min(ReadBufferBytes, end - offset));
  while (offset < end) {
    await checkpoint();
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, end - offset),
      offset,
    );
    if (bytesRead === 0) {
      throw new FileOperationConflict(
        "Staged file became shorter during hashing",
      );
    }
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
}

async function assertDigestWindow(
  handle: FileHandle,
  path: string,
  expected: FileIdentity,
): Promise<void> {
  assertDigestFile(await handle.stat({ bigint: true }), expected);
  await assertDigestPath(path, expected);
}

async function assertDigestPath(
  path: string,
  expected: FileIdentity,
): Promise<void> {
  if (!isDeepStrictEqual(await snapshotMovieStagingCopyFile(path), expected)) {
    throw new FileOperationConflict("Staged digest path identity changed");
  }
}

function assertDigestFile(native: NativeStat, expected: FileIdentity): void {
  if (
    !native.isFile() ||
    native.dev.toString() !== expected.device ||
    native.ino.toString() !== expected.inode ||
    native.size.toString() !== expected.sizeBytes ||
    native.mtimeNs.toString() !== expected.mtimeNs ||
    native.ctimeNs.toString() !== expected.ctimeNs
  ) {
    throw new FileOperationConflict("Staged digest file identity changed");
  }
}
