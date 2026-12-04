import {
  constants,
  lstat,
  open,
  realpath,
  type FileHandle,
} from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod";
import { exists, requireCapacity, syncDirectory } from "./operations-io.ts";
import { FileOperationConflict } from "./operations-types.ts";
import { ExclusiveCopyReceiptSchema } from "./verification.ts";

const MAX_CHUNK_BYTES = 1024 ** 3;
const BUFFER_BYTES = 1024 ** 2;
const FileIdentitySchema = ExclusiveCopyReceiptSchema.shape.partial;
type FileIdentity = z.infer<typeof FileIdentitySchema>;
type Ancestors = FileIdentity["ancestors"];
type FileStat = {
  isFile: () => boolean;
  dev: bigint;
  ino: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  size: bigint;
};

const CopyAllocation = {
  schemaVersion: z.literal(1),
  scratchId: z.uuid(),
  source: FileIdentitySchema,
};
export const MovieStagingCopyStateSchema = z.discriminatedUnion("phase", [
  z.strictObject({
    ...CopyAllocation,
    phase: z.literal("allocating"),
    partialAncestors: FileIdentitySchema.shape.ancestors,
  }),
  z.strictObject({
    ...CopyAllocation,
    phase: z.literal("copying"),
    partial: FileIdentitySchema,
    appendEnd: z.int().positive().optional(),
  }),
]);
export type MovieStagingCopyState = z.infer<typeof MovieStagingCopyStateSchema>;
type Copying = Extract<MovieStagingCopyState, { phase: "copying" }>;
type AdvanceInput = {
  source: string;
  staged: string;
  state: MovieStagingCopyState | undefined;
  persist: (state: MovieStagingCopyState) => Promise<void>;
  checkpoint: () => Promise<void>;
  beforeEffect: () => void;
  minimumFreeBytes?: number;
  chunkBytes?: number;
};
type CopyResult =
  | { status: "checkpoint" }
  | {
      status: "copied";
      partialPath: string;
      receipt: z.infer<typeof ExclusiveCopyReceiptSchema>;
    };

export function movieStagingPartialPath(staged: string, scratchId: string) {
  return `${staged}.partial-${z.uuid().parse(scratchId)}`;
}

/** The caller serializes the journal and scratch under its existing operation lock. */
export async function advanceMovieStagingCopy(
  input: AdvanceInput,
): Promise<CopyResult> {
  const chunkBytes = input.chunkBytes ?? MAX_CHUNK_BYTES;
  if (
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes <= 0 ||
    chunkBytes > MAX_CHUNK_BYTES
  ) {
    throw new Error("Invalid movie staging chunk size");
  }
  if (
    nodePath.resolve(input.source) !== input.source ||
    nodePath.resolve(input.staged) !== input.staged ||
    input.source === input.staged
  ) {
    throw new FileOperationConflict("Invalid movie staging paths");
  }
  const state =
    input.state?.phase === "copying"
      ? input.state
      : await allocate(input, input.state);
  const partialPath = movieStagingPartialPath(input.staged, state.scratchId);
  const source = await open(
    input.source,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const partial = await open(
      partialPath,
      constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      return await advanceOpenCopy(input, state, chunkBytes, {
        source,
        partial,
        partialPath,
      });
    } finally {
      await partial.close();
    }
  } finally {
    await source.close();
  }
}

async function allocate(
  input: AdvanceInput,
  cached: Extract<MovieStagingCopyState, { phase: "allocating" }> | undefined,
): Promise<Copying> {
  const allocation = cached ?? {
    schemaVersion: 1 as const,
    phase: "allocating" as const,
    scratchId: crypto.randomUUID(),
    source: await snapshotMovieStagingCopyFile(input.source),
    partialAncestors: await captureAncestors(input.staged),
  };
  await requireSource(input.source, allocation.source);
  await requireAncestors(input.staged, allocation.partialAncestors);
  // A crash can leave an inode at the planned name before ownership was saved.
  // Leave it protected and durably choose a different exclusive name.
  const occupied = await exists(
    movieStagingPartialPath(input.staged, allocation.scratchId),
  );
  const planned = occupied
    ? { ...allocation, scratchId: crypto.randomUUID() }
    : allocation;
  if (cached === undefined || occupied) {
    input.beforeEffect();
    await input.persist(planned);
  }
  const partialPath = movieStagingPartialPath(input.staged, planned.scratchId);
  await requireCapacity(
    partialPath,
    copySize(planned.source),
    input.minimumFreeBytes,
  );
  await requireSource(input.source, planned.source);
  await requireAncestors(partialPath, planned.partialAncestors);
  input.beforeEffect();
  const handle = await open(
    partialPath,
    constants.O_RDWR |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const partial = await syncPartial(input, partialPath, handle);
    if (
      partial.sizeBytes !== "0" ||
      !sameFacts(partial.ancestors, planned.partialAncestors)
    ) {
      throw new FileOperationConflict("Movie staging allocation changed");
    }
    await syncDirectory(nodePath.dirname(partialPath), input.beforeEffect);
    await requireSource(input.source, planned.source);
    requireSameSnapshot(
      partial,
      await snapshotMovieStagingCopyFile(partialPath),
    );
    const next: Copying = {
      schemaVersion: 1,
      phase: "copying",
      scratchId: planned.scratchId,
      source: planned.source,
      partial,
    };
    input.beforeEffect();
    await input.persist(next);
    return next;
  } finally {
    await handle.close();
  }
}

type OpenCopy = {
  source: FileHandle;
  partial: FileHandle;
  partialPath: string;
};

async function advanceOpenCopy(
  input: AdvanceInput,
  state: Copying,
  chunkBytes: number,
  handles: OpenCopy,
): Promise<CopyResult> {
  const sourceSize = copySize(state.source);
  const copiedSize = copySize(state.partial, true);
  if (
    copiedSize > sourceSize ||
    (state.appendEnd !== undefined &&
      (state.appendEnd <= copiedSize ||
        state.appendEnd > sourceSize ||
        state.appendEnd - copiedSize > MAX_CHUNK_BYTES))
  ) {
    throw new FileOperationConflict("Invalid movie staging journal offset");
  }
  await requireSource(input.source, state.source, handles.source);
  const current = await captureOpenPartial(
    handles.partialPath,
    handles.partial,
  );
  requireSameInode(state.partial, current);
  const currentSize = copySize(current, true);
  if (currentSize !== copiedSize) {
    return acknowledgeTail(input, state, handles, current);
  }
  requireSameSnapshot(state.partial, current);
  if (copiedSize === sourceSize) {
    return resultOf(state, handles.partialPath);
  }
  const end = state.appendEnd ?? Math.min(sourceSize, copiedSize + chunkBytes);
  await requireCapacity(
    handles.partialPath,
    end - copiedSize,
    input.minimumFreeBytes,
  );
  if (state.appendEnd === undefined) {
    input.beforeEffect();
    await input.persist({ ...state, appendEnd: end });
  }
  // The journal write may have awaited I/O. Fence the exact identities again
  // before touching the two already pinned descriptors.
  await requireSource(input.source, state.source, handles.source);
  requireSameSnapshot(
    state.partial,
    await captureOpenPartial(handles.partialPath, handles.partial),
  );
  await copyRange(input, handles, { start: copiedSize, end });
  return acknowledge(input, state, handles, end);
}

async function acknowledgeTail(
  input: AdvanceInput,
  state: Copying,
  handles: OpenCopy,
  existing: FileIdentity,
): Promise<CopyResult> {
  const start = copySize(state.partial, true);
  const end = copySize(existing, true);
  if (state.appendEnd === undefined || end <= start || end > state.appendEnd) {
    throw new FileOperationConflict(
      "Movie staging partial has an unexpected tail",
    );
  }
  const sourceBytes = Buffer.allocUnsafe(Math.min(BUFFER_BYTES, end - start));
  const partialBytes = Buffer.allocUnsafe(sourceBytes.length);
  for (let offset = start; offset < end; offset += sourceBytes.length) {
    await input.checkpoint();
    const count = Math.min(sourceBytes.length, end - offset);
    const sourceBlock = sourceBytes.subarray(0, count);
    const partialBlock = partialBytes.subarray(0, count);
    await readExact(handles.source, sourceBlock, offset);
    await readExact(handles.partial, partialBlock, offset);
    if (!sourceBlock.equals(partialBlock)) {
      throw new FileOperationConflict(
        "Movie staging partial tail differs from its source",
      );
    }
  }
  requireSameSnapshot(
    existing,
    await captureOpenPartial(handles.partialPath, handles.partial),
  );
  return acknowledge(input, state, handles, end);
}

async function copyRange(
  input: AdvanceInput,
  handles: OpenCopy,
  { start, end }: { start: number; end: number },
) {
  const buffer = new Uint8Array(Math.min(BUFFER_BYTES, end - start));
  for (let offset = start; offset < end; offset += buffer.length) {
    await input.checkpoint();
    const block = buffer.subarray(0, Math.min(buffer.length, end - offset));
    await readExact(handles.source, block, offset);
    await writeAt(handles.partial, block, offset, input.beforeEffect);
  }
}

async function acknowledge(
  input: AdvanceInput,
  state: Copying,
  handles: OpenCopy,
  expectedSize: number,
): Promise<CopyResult> {
  const partial = await syncPartial(
    input,
    handles.partialPath,
    handles.partial,
  );
  requireSameInode(state.partial, partial);
  if (copySize(partial, true) !== expectedSize) {
    throw new FileOperationConflict("Movie staging write length changed");
  }
  await requireSource(input.source, state.source, handles.source);
  requireSameSnapshot(
    partial,
    await captureOpenPartial(handles.partialPath, handles.partial),
  );
  const { appendEnd: _appendEnd, ...acknowledged } = { ...state, partial };
  input.beforeEffect();
  await input.persist(acknowledged);
  return resultOf(acknowledged, handles.partialPath);
}

function resultOf(state: Copying, partialPath: string): CopyResult {
  return state.source.sizeBytes === state.partial.sizeBytes
    ? {
        status: "copied",
        partialPath,
        receipt: {
          schemaVersion: 1,
          source: state.source,
          partial: state.partial,
        },
      }
    : { status: "checkpoint" };
}

async function syncPartial(
  input: AdvanceInput,
  path: string,
  handle: FileHandle,
) {
  await input.checkpoint();
  const before = await captureOpenPartial(path, handle);
  input.beforeEffect();
  await handle.sync();
  const after = await captureOpenPartial(path, handle);
  requireSameSnapshot(before, after);
  return after;
}

async function readExact(
  handle: FileHandle,
  bytes: Uint8Array,
  offset: number,
) {
  let done = 0;
  while (done < bytes.length) {
    const { bytesRead } = await handle.read(
      bytes,
      done,
      bytes.length - done,
      offset + done,
    );
    if (bytesRead === 0) {
      throw new FileOperationConflict(
        "Movie staging read ended before the recorded offset",
      );
    }
    done += bytesRead;
  }
}

async function writeAt(
  handle: FileHandle,
  bytes: Uint8Array,
  offset: number,
  beforeEffect: () => void,
) {
  let done = 0;
  while (done < bytes.length) {
    beforeEffect();
    const { bytesWritten } = await handle.write(
      bytes,
      done,
      bytes.length - done,
      offset + done,
    );
    if (bytesWritten === 0) {
      throw new FileOperationConflict("Movie staging write made no progress");
    }
    done += bytesWritten;
  }
}

function copySize(identity: FileIdentity, allowEmpty = false) {
  const size = Number(identity.sizeBytes);
  if (!Number.isSafeInteger(size) || size < (allowEmpty ? 0 : 1)) {
    throw new FileOperationConflict("Invalid movie staging file length");
  }
  return size;
}

function sameFacts(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function requireSameInode(expected: FileIdentity, actual: FileIdentity) {
  if (
    actual.device !== expected.device ||
    actual.inode !== expected.inode ||
    !sameFacts(actual.ancestors, expected.ancestors)
  ) {
    throw new FileOperationConflict("Movie staging file identity changed");
  }
}

function requireSameSnapshot(expected: FileIdentity, actual: FileIdentity) {
  if (!sameFacts(expected, actual)) {
    throw new FileOperationConflict("Movie staging file snapshot changed");
  }
}

async function requireSource(
  path: string,
  expected: FileIdentity,
  handle?: FileHandle,
) {
  const current = await snapshotMovieStagingCopyFile(path);
  requireSameSnapshot(expected, current);
  if (handle !== undefined) {
    requireSameSnapshot(
      current,
      factsOf(await handle.stat({ bigint: true }), current.ancestors),
    );
  }
}

async function captureOpenPartial(path: string, handle: FileHandle) {
  const current = await snapshotMovieStagingCopyFile(path);
  const info = await handle.stat({ bigint: true });
  if (info.nlink !== 1n) {
    throw new FileOperationConflict("Movie staging file is no longer private");
  }
  requireSameSnapshot(current, factsOf(info, current.ancestors));
  return current;
}

export async function snapshotMovieStagingCopyFile(path: string) {
  const ancestors = await captureAncestors(path);
  return factsOf(await lstat(path, { bigint: true }), ancestors);
}

function factsOf(info: FileStat, ancestors: Ancestors): FileIdentity {
  if (!info.isFile()) {
    throw new FileOperationConflict("Movie staging requires regular files");
  }
  return {
    device: info.dev.toString(),
    inode: info.ino.toString(),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
    ancestors,
    sizeBytes: info.size.toString(),
  };
}

async function requireAncestors(path: string, ancestors: Ancestors) {
  if (!sameFacts(ancestors, await captureAncestors(path))) {
    throw new FileOperationConflict("Movie staging parent identity changed");
  }
}

async function captureAncestors(path: string): Promise<Ancestors> {
  const ancestors: Ancestors = [];
  for (
    let parent = nodePath.dirname(path);
    ;
    parent = nodePath.dirname(parent)
  ) {
    const info = await lstat(parent, { bigint: true });
    if (!info.isDirectory() || (await realpath(parent)) !== parent) {
      throw new FileOperationConflict(
        "Movie staging ancestor is not a real directory",
      );
    }
    ancestors.push({
      path: parent,
      device: info.dev.toString(),
      inode: info.ino.toString(),
    });
    if (nodePath.dirname(parent) === parent) {
      return ancestors;
    }
  }
}
