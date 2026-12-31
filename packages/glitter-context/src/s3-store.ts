import { createHash } from "node:crypto";
import {
  GLITTER_CONTEXT_CORE_FILES,
  GlitterContextManifestSchema,
  STYLE_CARD_REL_PATH_PATTERN,
  type GlitterContextManifest,
} from "./schema.ts";
import type { S3ObjectStore } from "./s3-http.ts";

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeS3Prefix(prefix: string): string {
  return prefix.replaceAll(/^\/+|\/+$/gu, "");
}

function joinS3Key(prefix: string, relPath: string): string {
  const cleanPrefix = normalizeS3Prefix(prefix);
  return cleanPrefix.length === 0 ? relPath : `${cleanPrefix}/${relPath}`;
}

export function serializeJsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

function decodeJson(bytes: Uint8Array, label: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error: unknown) {
    throw new Error(`Invalid JSON in Glitter context object ${label}`, {
      cause: error,
    });
  }
}

async function readVerifiedManifest(
  store: S3ObjectStore,
  prefix: string,
): Promise<GlitterContextManifest> {
  const manifestKey = joinS3Key(prefix, "manifest.json");
  const bytes = await store.getObjectBytes(manifestKey);
  if (bytes === undefined) {
    throw new Error(`Missing Glitter context manifest at ${manifestKey}`);
  }
  const manifest = GlitterContextManifestSchema.parse(
    decodeJson(bytes, manifestKey),
  );
  for (const coreFile of GLITTER_CONTEXT_CORE_FILES) {
    if (!Object.hasOwn(manifest.files, coreFile)) {
      throw new Error(
        `Glitter context manifest at ${manifestKey} is missing required file ${coreFile}`,
      );
    }
  }
  return manifest;
}

async function readVerifiedStoreJson(input: {
  store: S3ObjectStore;
  prefix: string;
  relPath: string;
  manifest: GlitterContextManifest;
}): Promise<unknown> {
  const entry = input.manifest.files[input.relPath];
  if (entry === undefined) {
    throw new Error(`Glitter context manifest does not list ${input.relPath}`);
  }
  const key = joinS3Key(input.prefix, input.relPath);
  const bytes = await input.store.getObjectBytes(key);
  if (bytes === undefined) {
    throw new Error(`Missing Glitter context object at ${key}`);
  }
  const actualSha = sha256Hex(bytes);
  if (actualSha !== entry.sha256 || bytes.byteLength !== entry.bytes) {
    throw new Error(
      `Checksum mismatch for Glitter context object ${key}: expected ${entry.sha256} (${String(entry.bytes)}B), got ${actualSha} (${String(bytes.byteLength)}B)`,
    );
  }
  return decodeJson(bytes, key);
}

export async function readManifestAndGraphFiles(
  store: S3ObjectStore,
  prefix: string,
): Promise<{
  manifest: GlitterContextManifest;
  peopleDocument: unknown;
  relationshipsDocument: unknown;
}> {
  const manifest = await readVerifiedManifest(store, prefix);
  const [peopleDocument, relationshipsDocument] = await Promise.all([
    readVerifiedStoreJson({ store, prefix, relPath: "people.json", manifest }),
    readVerifiedStoreJson({
      store,
      prefix,
      relPath: "relationships.json",
      manifest,
    }),
  ]);
  return { manifest, peopleDocument, relationshipsDocument };
}

export async function readManifestAndBundleFiles(
  store: S3ObjectStore,
  prefix: string,
): Promise<{
  manifest: GlitterContextManifest;
  peopleDocument: unknown;
  relationshipsDocument: unknown;
  loreDocument: unknown;
  generationStateDocument: unknown;
  styleCards: Record<string, unknown>;
}> {
  const manifest = await readVerifiedManifest(store, prefix);
  const coreSet = new Set<string>(GLITTER_CONTEXT_CORE_FILES);
  const styleCardEntries: { personId: string; relPath: string }[] = [];

  for (const relPath of Object.keys(manifest.files).toSorted()) {
    if (coreSet.has(relPath)) {
      continue;
    }
    const match = STYLE_CARD_REL_PATH_PATTERN.exec(relPath);
    const personId = match?.[1];
    if (personId === undefined) {
      throw new Error(
        `Unexpected file in Glitter context manifest: ${relPath}`,
      );
    }
    styleCardEntries.push({ personId, relPath });
  }

  const [
    peopleDocument,
    relationshipsDocument,
    loreDocument,
    generationStateDocument,
    ...styleCardValues
  ] = await Promise.all([
    readVerifiedStoreJson({ store, prefix, relPath: "people.json", manifest }),
    readVerifiedStoreJson({
      store,
      prefix,
      relPath: "relationships.json",
      manifest,
    }),
    readVerifiedStoreJson({ store, prefix, relPath: "lore.json", manifest }),
    readVerifiedStoreJson({
      store,
      prefix,
      relPath: "generation-state.json",
      manifest,
    }),
    ...styleCardEntries.map(
      async ({ relPath }) =>
        await readVerifiedStoreJson({ store, prefix, relPath, manifest }),
    ),
  ]);

  const styleCards: Record<string, unknown> = {};
  for (const [index, entry] of styleCardEntries.entries()) {
    styleCards[entry.personId] = styleCardValues[index];
  }

  return {
    manifest,
    peopleDocument,
    relationshipsDocument,
    loreDocument,
    generationStateDocument,
    styleCards,
  };
}

async function putAndVerifyStoreObject(
  store: S3ObjectStore,
  key: string,
  bytes: Uint8Array,
): Promise<void> {
  if (store.putObjectBytes === undefined) {
    throw new Error("Glitter context object store does not support writes");
  }
  const expectedSha = sha256Hex(bytes);
  await store.putObjectBytes(key, bytes, "application/json");
  const readBack = await store.getObjectBytes(key);
  if (readBack === undefined) {
    throw new Error(`Glitter context object disappeared after write: ${key}`);
  }
  const actualSha = sha256Hex(readBack);
  if (actualSha !== expectedSha || readBack.byteLength !== bytes.byteLength) {
    throw new Error(
      `Glitter context readback mismatch at ${key}: expected ${expectedSha}, got ${actualSha}`,
    );
  }
}

export async function writeVerifiedBundleToStore(input: {
  store: S3ObjectStore;
  files: ReadonlyMap<string, Uint8Array>;
  version: string;
  uploadedAt: string;
  source: string;
  currentPrefix: string;
  snapshotsPrefix: string;
}): Promise<{
  manifest: GlitterContextManifest;
  manifestSha256: string;
  snapshotPrefix: string;
  currentPrefix: string;
  writtenKeys: string[];
}> {
  const manifestFiles: Record<string, { sha256: string; bytes: number }> = {};
  const sortedPaths = [...input.files.keys()].toSorted();
  for (const relPath of sortedPaths) {
    const bytes = input.files.get(relPath);
    if (bytes !== undefined) {
      manifestFiles[relPath] = {
        sha256: sha256Hex(bytes),
        bytes: bytes.byteLength,
      };
    }
  }
  const manifest = GlitterContextManifestSchema.parse({
    schemaVersion: 1,
    version: input.version,
    uploadedAt: input.uploadedAt,
    source: input.source,
    files: manifestFiles,
  });
  const manifestBytes = serializeJsonBytes(manifest);
  const manifestSha256 = sha256Hex(manifestBytes);

  const currentPrefix = normalizeS3Prefix(input.currentPrefix);
  const snapshotPrefix = joinS3Key(input.snapshotsPrefix, input.version);
  const writtenKeys: string[] = [];

  for (const prefix of [snapshotPrefix, currentPrefix]) {
    for (const relPath of sortedPaths) {
      const bytes = input.files.get(relPath);
      if (bytes === undefined) {
        throw new Error(`Missing serialized bytes for ${relPath}`);
      }
      const key = joinS3Key(prefix, relPath);
      await putAndVerifyStoreObject(input.store, key, bytes);
      writtenKeys.push(key);
    }
    const manifestKey = joinS3Key(prefix, "manifest.json");
    await putAndVerifyStoreObject(input.store, manifestKey, manifestBytes);
    writtenKeys.push(manifestKey);
  }

  return {
    manifest,
    manifestSha256,
    snapshotPrefix,
    currentPrefix,
    writtenKeys,
  };
}
