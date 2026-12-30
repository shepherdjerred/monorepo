import { PutObjectCommand } from "@aws-sdk/client-s3";
import {
  buildGlitterContextSerializedFiles,
  loadGlitterContextFromStore,
  publishGlitterContextToStore,
  type GlitterContextObjectStore,
  type GlitterContextRawBundle,
  type LoadedGlitterContext,
  type PublishGlitterContextResult,
} from "@shepherdjerred/glitter-context";
import {
  createArchiveStore,
  getObjectBytes,
  type CorpusStore,
} from "#activities/discord-archive/discord-archive-store.ts";
import { glitterContextProposalChecksum } from "#activities/glitter/context/refresh/glitter-context-refresh-identity.ts";
import { isAllowedGlitterContextRefreshPath } from "#activities/glitter/context/refresh/glitter-context-refresh-paths.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";

export function createCorpusContextObjectStore(
  store: CorpusStore,
): GlitterContextObjectStore {
  return {
    getObjectBytes: async (key: string) => await getObjectBytes(store, key),
    putObjectBytes: async (
      key: string,
      body: Uint8Array,
      contentType: string,
    ) => {
      await store.client.send(
        new PutObjectCommand({
          Bucket: store.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          Metadata: { sha256: sha256(body) },
        }),
      );
    },
  };
}

export async function loadGlitterContextFromCorpusStore(
  store: CorpusStore = createArchiveStore(glitterGuildProfile()),
): Promise<LoadedGlitterContext> {
  return await loadGlitterContextFromStore({
    store: createCorpusContextObjectStore(store),
  });
}

export async function publishGlitterContextToCorpusStore(input: {
  store?: CorpusStore | undefined;
  bundle: GlitterContextRawBundle;
  version: string;
  uploadedAt: string;
  source: string;
}): Promise<PublishGlitterContextResult> {
  const store = input.store ?? createArchiveStore(glitterGuildProfile());
  return await publishGlitterContextToStore({
    store: createCorpusContextObjectStore(store),
    bundle: input.bundle,
    version: input.version,
    uploadedAt: input.uploadedAt,
    source: input.source,
  });
}

function bytesEqual(
  left: Uint8Array | undefined,
  right: Uint8Array | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  return left.every((byte, index) => byte === right[index]);
}

export function diffGlitterContextBundles(
  before: GlitterContextRawBundle,
  after: GlitterContextRawBundle,
): { changedFiles: string[]; proposalSha256: string } {
  const beforeFiles = buildGlitterContextSerializedFiles(before);
  const afterFiles = buildGlitterContextSerializedFiles(after);
  const allPaths = [
    ...new Set([...beforeFiles.keys(), ...afterFiles.keys()]),
  ].toSorted();
  const changedEntries: { path: string; bytes: Uint8Array | null }[] = [];

  for (const relPath of allPaths) {
    const previous = beforeFiles.get(relPath);
    const next = afterFiles.get(relPath);
    if (!bytesEqual(previous, next)) {
      if (!isAllowedGlitterContextRefreshPath(relPath)) {
        throw new Error(
          `Glitter context refresh changed disallowed path: ${relPath}`,
        );
      }
      changedEntries.push({ path: relPath, bytes: next ?? null });
    }
  }

  return {
    changedFiles: changedEntries.map((entry) => entry.path),
    proposalSha256: glitterContextProposalChecksum(changedEntries),
  };
}
