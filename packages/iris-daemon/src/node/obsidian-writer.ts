import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ObsidianVaultSchema,
  type ApprovalRisk,
  type BrokerRequest,
  type ObsidianVault,
} from "@shepherdjerred/iris-protocol/approvals";
import { z } from "zod";
import { keepNoteCopy, writeNote } from "#src/node/gates/note-files.ts";
import { computeExistingObsidianDiff } from "#src/node/gates/obsidian-diff.ts";
import type { ApprovalDescriptor } from "#src/node/permissions/action-item.ts";
import { discoverObsidianVaults } from "#src/node/sync-apps.ts";

export type ObsidianWriteRequest = Extract<
  BrokerRequest,
  { action: "obsidian_write" }
>;

export type ObsidianVaultEntry = {
  readonly slug: string;
  readonly label: string;
  readonly path: string;
};

export type ObsidianVaultRoots = Readonly<
  Record<string, string | ObsidianVaultEntry>
>;

const ALLOWED_EXTENSIONS = new Set([".md", ".markdown", ".canvas", ".txt"]);
const PREVIEW_CHAR_LIMIT = 4000;

const EnvVaultValueSchema = z.union([
  z.string().trim().min(1),
  z.object({
    path: z.string().trim().min(1),
    label: z.string().trim().min(1).optional(),
  }),
]);
const EnvVaultsMapSchema = z.record(ObsidianVaultSchema, EnvVaultValueSchema);

function expandHomePath(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/")) return path.join(homeDir, trimmed.slice(2));
  return trimmed;
}

export function slugifyVaultName(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 64);
}

function normalizeVaultEntry(
  slug: string,
  entry: string | ObsidianVaultEntry,
): ObsidianVaultEntry {
  if (typeof entry !== "string") return entry;
  const trimmed = entry.trim();
  const base = path.basename(trimmed);
  return {
    slug,
    label: base === "" ? slug : base,
    path: trimmed,
  };
}

export function getObsidianVaultPaths(
  vaultRoots: ObsidianVaultRoots,
): readonly string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const value of Object.values(vaultRoots)) {
    const rawPath = typeof value === "string" ? value : value.path;
    const trimmed = rawPath.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    paths.push(trimmed);
  }
  return paths;
}

function parseConfiguredObsidianVaults(
  rawJson: string,
  homeDir: string,
): ObsidianVaultRoots {
  let json: unknown;
  try {
    json = JSON.parse(rawJson);
  } catch (error) {
    throw new Error(
      `Invalid IRIS_OBSIDIAN_VAULTS JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const parsed = EnvVaultsMapSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Invalid IRIS_OBSIDIAN_VAULTS configuration: ${parsed.error.message}`,
    );
  }
  const roots: Record<string, ObsidianVaultEntry> = {};
  for (const [slug, value] of Object.entries(parsed.data)) {
    const rawPath = typeof value === "string" ? value : value.path;
    const expanded = expandHomePath(rawPath, homeDir);
    const label =
      typeof value === "string"
        ? path.basename(expanded) || slug
        : (value.label ?? (path.basename(expanded) || slug));
    roots[slug] = { slug, label, path: expanded };
  }
  return roots;
}

function uniqueVaultSlug(
  base: string,
  existing: Record<string, ObsidianVaultEntry>,
): string {
  const seed = base === "" ? "vault" : base;
  if (!Object.hasOwn(existing, seed)) return seed;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const suffixText = `-${String(suffix)}`;
    const candidate = `${seed.slice(0, 64 - suffixText.length)}${suffixText}`;
    if (!Object.hasOwn(existing, candidate)) return candidate;
  }
  return seed;
}

export async function discoverObsidianVaultRoots(
  homeDir = os.homedir(),
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<ObsidianVaultRoots> {
  const rawConfigured = env["IRIS_OBSIDIAN_VAULTS"]?.trim();
  if (rawConfigured !== undefined && rawConfigured !== "") {
    return parseConfiguredObsidianVaults(rawConfigured, homeDir);
  }

  const discovered = await discoverObsidianVaults(homeDir);
  const roots: Record<string, ObsidianVaultEntry> = {};
  const ordered: ObsidianVaultEntry[] = [];
  for (const vault of discovered) {
    const slug = uniqueVaultSlug(slugifyVaultName(vault.name), roots);
    const entry: ObsidianVaultEntry = {
      slug,
      label: vault.name,
      path: vault.path,
    };
    roots[slug] = entry;
    ordered.push(entry);
  }

  if (ordered.length > 0 && !Object.hasOwn(roots, "main")) {
    const primary =
      ordered.find((entry) => entry.slug.startsWith("main")) ?? ordered[0];
    if (primary !== undefined) {
      roots["main"] = {
        slug: "main",
        label: primary.label,
        path: primary.path,
      };
    }
  }

  return roots;
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function resolveNearestRealParent(targetPath: string): Promise<string> {
  const missingSegments: string[] = [];
  let cursor = targetPath;
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const resolved = await realpath(cursor);
      return missingSegments.length === 0
        ? resolved
        : path.join(resolved, ...missingSegments.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return targetPath;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
  return targetPath;
}

function validateRelativeObsidianPath(rawPath: string): {
  readonly normalized: string;
  readonly topFolder: string;
} {
  if (rawPath.includes("\0")) {
    throw new Error("Path must not contain NUL bytes.");
  }
  if (rawPath.includes("\\")) {
    throw new Error("Path must use forward slashes ('/').");
  }
  const trimmed = rawPath.trim();
  if (trimmed === "" || trimmed.startsWith("/")) {
    throw new Error("Path must be relative to the vault root.");
  }
  const segments = trimmed.split("/").filter((s) => s !== "");
  if (segments.length === 0) {
    throw new Error("Path must target a file inside the vault.");
  }
  for (const segment of segments) {
    if (segment === "." || segment === "..") {
      throw new Error("Path traversal ('..' or '.') is not permitted.");
    }
    if (segment.startsWith(".")) {
      throw new Error(
        `Hidden or Obsidian system path segment "${segment}" is not permitted.`,
      );
    }
  }
  const normalized = segments.join("/");
  const ext = path.extname(normalized).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new Error(
      `Only Obsidian text/note files (.md, .markdown, .canvas, .txt) may be written; got "${ext || "(none)"}".`,
    );
  }
  const topFolder = segments.length > 1 ? (segments[0] ?? "root") : "root";
  return { normalized, topFolder };
}

async function resolveValidatedVaultTarget(
  req: ObsidianWriteRequest,
  vaultRoots: ObsidianVaultRoots,
): Promise<{
  readonly normalizedRel: string;
  readonly topFolder: string;
  readonly rawRoot: string;
  readonly targetPath: string;
  readonly vaultLabel: string;
}> {
  const { normalized, topFolder } = validateRelativeObsidianPath(
    req.relativePath,
  );
  const rawEntry = Object.hasOwn(vaultRoots, req.vault)
    ? vaultRoots[req.vault]
    : undefined;
  if (rawEntry === undefined) {
    const available = Object.keys(vaultRoots).sort();
    const hint =
      available.length > 0
        ? `Configured vaults: ${available.join(", ")}.`
        : "No Obsidian vaults are configured or discovered (set IRIS_OBSIDIAN_VAULTS or open a vault in Obsidian).";
    throw new Error(`Unknown Obsidian vault "${req.vault}". ${hint}`);
  }
  const entry = normalizeVaultEntry(req.vault, rawEntry);
  const resolvedRoot = await realpath(entry.path).catch(() =>
    path.resolve(entry.path),
  );
  const candidate = path.resolve(resolvedRoot, normalized);
  if (!isInsideRoot(candidate, resolvedRoot)) {
    throw new Error("Resolved path escapes the Obsidian vault root.");
  }
  const realCandidate = await resolveNearestRealParent(candidate);
  if (!isInsideRoot(realCandidate, resolvedRoot)) {
    throw new Error("Symlink target escapes the Obsidian vault root.");
  }
  return {
    normalizedRel: normalized,
    topFolder,
    rawRoot: entry.path,
    targetPath: realCandidate,
    vaultLabel: entry.label,
  };
}

async function inspectTargetStat(
  target: { readonly targetPath: string; readonly normalizedRel: string },
  mode: ObsidianWriteRequest["mode"],
): Promise<{ readonly existed: boolean; readonly previousBytes: number }> {
  const existingStat = await stat(target.targetPath).catch(() => null);
  if (existingStat?.isDirectory() === true) {
    throw new Error(`Target path "${target.normalizedRel}" is a directory.`);
  }
  const existed = existingStat !== null;
  if (existed && mode === "create") {
    throw new Error(
      `Refusing to create "${target.normalizedRel}": note already exists (use --mode overwrite or --mode append).`,
    );
  }
  return { existed, previousBytes: existingStat?.size ?? 0 };
}

export async function prepareObsidianWriteDescriptor(
  req: ObsidianWriteRequest,
  vaultRoots: ObsidianVaultRoots,
): Promise<
  ApprovalDescriptor & {
    /** Creating a note or adding to one is easy to undo, so neither asks. */
    readonly replacesNote: boolean;
  }
> {
  const target = await resolveValidatedVaultTarget(req, vaultRoots);
  const { existed, previousBytes } = await inspectTargetStat(target, req.mode);

  const verb =
    req.mode === "append" ? "Append to" : existed ? "Overwrite" : "Create";
  const newBytes = Buffer.byteLength(req.content, "utf8");
  const contentPreview = req.content.slice(0, PREVIEW_CHAR_LIMIT);
  const replacesNote = existed && req.mode === "overwrite";
  const risk: ApprovalRisk = replacesNote ? "medium" : "low";

  const diffDetails = existed
    ? await computeExistingObsidianDiff({
        targetPath: target.targetPath,
        previousBytes,
        mode: req.mode,
        newContent: req.content,
        newBytes,
      })
    : null;

  return {
    kind: "obsidian_write",
    scopeKey: `obsidian:${req.vault}:${target.topFolder}`,
    scopeLabel: `Replacing notes in ${target.vaultLabel}/${target.topFolder}`,
    onceOnly: false,
    replacesNote,
    reason: req.reason,
    summary: `${verb} ${target.vaultLabel}/${target.normalizedRel}`,
    risk,
    details: {
      vault: req.vault,
      vaultLabel: target.vaultLabel,
      relativePath: target.normalizedRel,
      mode: req.mode,
      reason: req.reason,
      existed,
      previousBytes,
      newBytes,
      contentPreview,
      truncated: req.content.length > PREVIEW_CHAR_LIMIT,
      risk,
      ...diffDetails,
    },
  };
}

export async function executeObsidianWrite(
  req: ObsidianWriteRequest,
  vaultRoots: ObsidianVaultRoots,
  noteCopiesDir: string,
): Promise<{
  readonly vault: ObsidianVault;
  readonly vaultLabel: string;
  readonly relativePath: string;
  readonly mode: ObsidianWriteRequest["mode"];
  readonly bytesWritten: number;
  readonly existed: boolean;
}> {
  const target = await resolveValidatedVaultTarget(req, vaultRoots);
  const { existed } = await inspectTargetStat(target, req.mode);

  let finalContent = req.content;
  if (existed && req.mode === "append") {
    const prev = await readFile(target.targetPath, "utf8");
    const needsNewline = prev.length > 0 && !prev.endsWith("\n");
    finalContent = `${prev}${needsNewline ? "\n" : ""}${req.content}`;
  }

  const parentDir = path.dirname(target.targetPath);
  await mkdir(parentDir, { recursive: true });
  // Re-verify parent realpath after mkdir to guard against symlink races.
  const resolvedRoot = await realpath(target.rawRoot);
  const resolvedParent = await realpath(parentDir);
  const finalPath = path.join(resolvedParent, path.basename(target.targetPath));
  if (!isInsideRoot(finalPath, resolvedRoot)) {
    throw new Error("Target directory resolved outside Obsidian vault.");
  }

  if (existed) {
    await keepNoteCopy(
      finalPath,
      path.join(noteCopiesDir, req.vault, target.normalizedRel),
    );
  }
  await writeNote(finalPath, finalContent);

  return {
    vault: req.vault,
    vaultLabel: target.vaultLabel,
    relativePath: target.normalizedRel,
    mode: req.mode,
    bytesWritten: Buffer.byteLength(finalContent, "utf8"),
    existed,
  };
}
