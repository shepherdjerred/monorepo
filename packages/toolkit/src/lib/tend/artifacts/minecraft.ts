import { readdir } from "node:fs/promises";
import path from "node:path";
import { computePathBytes, isReparsePointOrSymlink } from "./allowlist.ts";
import {
  formatDurationCompact,
  readSortedNames,
  statDirectoryMtime,
} from "#lib/tend/paths.ts";
import { formatByteSize, type TendCandidate } from "#lib/tend/types.ts";

const MC_ARTIFACT_MIN_AGE_MS = 72 * 60 * 60 * 1000;
const MC_SUBDIRS = ["runs", "clients", "suites", "reviews", "evals"] as const;
const MC_DATA_DIRECTORIES = new Set<string>([
  ...MC_SUBDIRS,
  "cache",
  "captures",
  "sandboxes",
  "suite-blobs",
]);
const MC_SUITE_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu;

type Options = {
  readonly homeDir: string;
  readonly nowMs: number;
  readonly isHeld: (target: string) => boolean;
  readonly onInspected: () => void;
  readonly onCandidate: (candidate: TendCandidate) => Promise<void>;
};

export async function sweepMinecraftArtifacts(ctx: Options): Promise<void> {
  const mcRoot = path.join(ctx.homeDir, ".toolkit", "mc");
  if (
    (await isReparsePointOrSymlink(path.dirname(mcRoot))) ||
    (await isReparsePointOrSymlink(mcRoot))
  )
    return;
  for (const sub of MC_SUBDIRS) {
    await sweepMcArtifactDirectory(ctx, path.join(mcRoot, sub), sub, false);
  }
  const pending = [mcRoot];
  for (let root = pending.pop(); root !== undefined; root = pending.pop()) {
    const children = await readdir(root, { withFileTypes: true }).catch(
      () => [],
    );
    for (const child of children) {
      if (!child.isDirectory() || child.isSymbolicLink()) continue;
      const dir = path.join(root, child.name);
      if (root !== mcRoot && child.name === "suites") {
        await sweepMcArtifactDirectory(ctx, dir, "suites", true);
      } else if (!MC_DATA_DIRECTORIES.has(child.name)) {
        pending.push(dir);
      }
    }
  }
}

async function sweepMcArtifactDirectory(
  ctx: Options,
  directory: string,
  kind: (typeof MC_SUBDIRS)[number],
  nestedSuite: boolean,
): Promise<void> {
  if (await isReparsePointOrSymlink(directory)) return;
  for (const name of await readSortedNames(directory)) {
    if (nestedSuite && !MC_SUITE_ID.test(name)) continue;
    const candidate = await inspectMcArtifact(
      ctx,
      path.join(directory, name),
      kind,
      nestedSuite,
    );
    if (candidate !== null) await ctx.onCandidate(candidate);
  }
}

async function inspectMcArtifact(
  ctx: Options,
  target: string,
  kind: (typeof MC_SUBDIRS)[number],
  nestedSuite: boolean,
): Promise<TendCandidate | null> {
  if (await isReparsePointOrSymlink(target)) return null;
  if (nestedSuite && !(await isCaptureSuite(target))) return null;
  const mtimeMs = await statDirectoryMtime(target);
  if (mtimeMs === null) return null;
  ctx.onInspected();
  const ageMs = Math.max(0, ctx.nowMs - mtimeMs);
  if (ageMs < MC_ARTIFACT_MIN_AGE_MS || ctx.isHeld(target)) return null;
  const bytes = kind === "suites" ? await computePathBytes(target) : undefined;
  return {
    id: `mc-${kind}:${target}`,
    surface: "artifacts",
    kind: `mc-${kind}`,
    target,
    reason: `aged Minecraft ${kind} directory (${formatDurationCompact(ageMs)} old${bytes === undefined ? "" : `, ${formatByteSize(bytes)}`})`,
    ageSeconds: Math.floor(ageMs / 1000),
    ...(bytes === undefined ? {} : { metadata: { bytes } }),
  };
}

async function isCaptureSuite(directory: string): Promise<boolean> {
  return (
    (await Bun.file(path.join(directory, "request.json")).exists()) ||
    (await Bun.file(path.join(directory, "run.json")).exists())
  );
}
