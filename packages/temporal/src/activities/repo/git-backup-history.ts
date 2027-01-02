import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod/v4";
import { runGitSubprocess, type GitSubprocessHooks } from "./git-backup-git.ts";
import {
  IncrementalManifestSchema,
  type GitBackupLatestManifest,
  type GitBackupObjectStore,
  type IncrementalManifest,
} from "./git-backup-store.ts";

// One independent full, then at most six changed Git states. Issue-only
// snapshots reuse the generation without extending the chain.
const MAX_GENERATIONS = 7;
const Digest = z.string().regex(/^[a-f0-9]{64}$/u);
const GenerationSchema = z.object({
  schemaVersion: z.literal(1),
  parent: Digest.nullable(),
  bundleSha256: Digest.nullable(),
});
type Generation = z.infer<typeof GenerationSchema> & {
  id: string;
  bytes: Uint8Array;
};

function parseGeneration(id: string, bytes: Uint8Array): Generation {
  if (createHash("sha256").update(bytes).digest("hex") !== id) {
    throw new Error(`Git generation manifest digest mismatch for ${id}`);
  }
  const metadata = GenerationSchema.parse(
    JSON.parse(Buffer.from(bytes).toString("utf8")),
  );
  return { id, bytes, ...metadata };
}

function root(manifest: GitBackupLatestManifest): string {
  return `${manifest.owner}/${manifest.repo}/v2/`;
}

async function loadChain(
  store: GitBackupObjectStore,
  point: IncrementalManifest,
  cache: Map<string, Generation>,
): Promise<Generation[]> {
  const chain: Generation[] = [];
  let id: string | null = point.generationId;
  while (id !== null) {
    if (chain.length >= MAX_GENERATIONS) {
      throw new Error("Invalid Git generation ancestry");
    }
    let generation = cache.get(id);
    if (generation === undefined) {
      const key = `${root(point)}generations/${id}/manifest.json`;
      generation = parseGeneration(id, await store.readBytes(key));
      cache.set(id, generation);
    }
    chain.push(generation);
    id = generation.parent;
  }
  return chain;
}

export async function captureGitHistory(input: {
  readonly owner: string;
  readonly repo: string;
  readonly mirrorPath: string;
  readonly scratchDir: string;
  readonly store: GitBackupObjectStore;
  readonly previous: IncrementalManifest | undefined;
  readonly hooks: GitSubprocessHooks;
  readonly scriptPath: string;
}): Promise<string> {
  const { store, previous, hooks } = input;
  const prefix = `${input.owner}/${input.repo}/v2/generations/`;
  const directory = path.join(input.scratchDir, "generations");
  const parents =
    previous === undefined ? [] : await loadChain(store, previous, new Map());
  const parent =
    parents.length < MAX_GENERATIONS ? previous?.generationId : undefined;
  if (parent !== undefined) {
    for (const generation of parents) {
      const location = path.join(directory, generation.id);
      await mkdir(location, { recursive: true });
      await writeFile(path.join(location, "manifest.json"), generation.bytes);
      if (generation.bundleSha256 !== null) {
        await store.download(
          `${prefix}${generation.id}/objects.bundle`,
          path.join(location, "objects.bundle"),
        );
      }
    }
  }

  // The same standalone tool used for disaster recovery restores the candidate
  // in an empty repository and runs fsck before returning a generation ID.
  const python = Bun.which("python3");
  const git = Bun.which("git");
  if (python === null || git === null) {
    throw new Error("Git generation capture requires python3 and git");
  }
  const searchPath = [path.dirname(python), path.dirname(git)].join(
    path.delimiter,
  );
  const result = await runGitSubprocess({
    command: "python3",
    args: [
      "-I",
      input.scriptPath,
      "capture",
      input.mirrorPath,
      directory,
      ...(parent === undefined ? [] : ["--parent", parent]),
    ],
    auth: { env: { PATH: searchPath }, secrets: [] },
    hooks,
    stepLabel: `git-history:${input.owner}/${input.repo}`,
  });
  const id = Digest.parse(result.stdout.trim());
  const location = path.join(directory, id);
  const bytes = await readFile(path.join(location, "manifest.json"));
  const generation = parseGeneration(id, bytes);
  if (generation.parent !== (parent ?? null)) {
    throw new Error("Git capture returned the wrong parent");
  }
  if (generation.bundleSha256 !== null) {
    await store.putFile(
      `${prefix}${id}/objects.bundle`,
      path.join(location, "objects.bundle"),
      "application/octet-stream",
      hooks,
    );
  }
  await store.putBytes(
    `${prefix}${id}/manifest.json`,
    bytes,
    "application/json",
  );
  return id;
}

function pointKey(point: IncrementalManifest): string {
  return `${root(point)}snapshots/${point.snapshotId}.json`;
}

export async function publishGitHistory(
  store: GitBackupObjectStore,
  manifest: IncrementalManifest,
  previous: GitBackupLatestManifest | undefined,
): Promise<void> {
  const required = await dependencies(store, manifest, new Map());
  const available = new Set(await store.listKeys(root(manifest)));
  assertPresent(required, available);
  if (previous?.schemaVersion === 1) {
    await store.putBytes(
      `${root(previous)}legacy-latest.json`,
      Buffer.from(JSON.stringify(previous)),
      "application/json",
    );
  }
  await store.putBytes(
    pointKey(manifest),
    Buffer.from(JSON.stringify(manifest)),
    "application/json",
  );
  await store.writeLatest(manifest);
}

const POINT = /^snapshots\/\d{4}-\d{2}-\d{2}T\d{6}Z-[a-f0-9]{12}\.json$/u;
const SIDECAR =
  /^snapshots\/\d{4}-\d{2}-\d{2}T\d{6}Z-[a-f0-9]{12}\.(?:wiki\.bundle|lfs\.tar|issues\.json)\.zst$/u;
function assertPresent(
  required: Iterable<string>,
  available: ReadonlySet<string>,
): void {
  for (const key of required) {
    if (!available.has(key))
      throw new Error(`Missing retained Git backup object ${key}`);
  }
}

async function dependencies(
  store: GitBackupObjectStore,
  point: IncrementalManifest,
  cache: Map<string, Generation>,
): Promise<string[]> {
  const prefix = root(point);
  const required = [point.issuesKey];
  if (point.lfsKey !== null) required.push(point.lfsKey);
  if (point.wikiBundleKey !== null) required.push(point.wikiBundleKey);
  if (
    point.lfsObjectCount > 0 !== (point.lfsKey !== null) ||
    point.wikiRefCount > 0 !== (point.wikiBundleKey !== null) ||
    required.some(
      (key) =>
        !key.startsWith(prefix) || !SIDECAR.test(key.slice(prefix.length)),
    )
  )
    throw new Error("Invalid Git snapshot sidecars");
  for (const generation of await loadChain(store, point, cache)) {
    const base = `${prefix}generations/${generation.id}/`;
    required.push(`${base}manifest.json`);
    if (generation.bundleSha256 !== null)
      required.push(`${base}objects.bundle`);
  }
  return required;
}

async function snapshotClosure(
  store: GitBackupObjectStore,
  current: IncrementalManifest,
  points: readonly string[],
  cache: Map<string, Generation>,
): Promise<Set<string>> {
  const prefix = root(current);
  const protect = new Set<string>();
  for (const key of points) {
    const bytes = await store.readBytes(key);
    const point = IncrementalManifestSchema.parse(
      JSON.parse(Buffer.from(bytes).toString("utf8")),
    );
    if (
      pointKey(point) !== key ||
      root(point) !== prefix ||
      (key === pointKey(current) && !isDeepStrictEqual(point, current))
    ) {
      throw new Error(`Invalid Git backup snapshot identity at ${key}`);
    }
    protect.add(key);
    for (const object of await dependencies(store, point, cache))
      protect.add(object);
  }
  return protect;
}

export async function pruneGitHistory(
  store: GitBackupObjectStore,
  current: IncrementalManifest,
  keep: number,
): Promise<number> {
  const prefix = root(current);
  const inventory = new Set(await store.listKeys(prefix));
  const points = [...inventory]
    .filter(
      (key) => key.startsWith(prefix) && POINT.test(key.slice(prefix.length)),
    )
    .toSorted()
    .reverse();
  if (
    !Number.isSafeInteger(keep) ||
    keep < 1 ||
    points[0] !== pointKey(current)
  ) {
    throw new Error(
      "Refusing to prune Git history with a stale or missing latest snapshot",
    );
  }
  const cache = new Map<string, Generation>();
  const protect = await snapshotClosure(
    store,
    current,
    points.slice(0, keep),
    cache,
  );
  assertPresent(protect, inventory);
  // An uploader may have already put sidecars or a whole new generation
  // before publishing its recovery point. Only an expired snapshot manifest
  // establishes ownership of an object for deletion.
  const candidates = await snapshotClosure(
    store,
    current,
    points.slice(keep),
    cache,
  );
  const expired = [...candidates].filter(
    (key) => inventory.has(key) && !protect.has(key),
  );
  if (expired.length > 0) {
    const latest = await store.readLatest(current.owner, current.repo);
    if (!isDeepStrictEqual(latest, current)) {
      throw new Error("Git latest pointer moved during retention");
    }
    await store.deleteKeys(expired);
  }
  return expired.length;
}
