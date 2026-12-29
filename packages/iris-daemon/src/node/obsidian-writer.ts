import {
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  ApprovalRisk,
  BrokerRequest,
  ObsidianVault,
} from "@shepherdjerred/iris-protocol/approvals";
import { computeExistingObsidianDiff } from "#src/node/gates/obsidian-diff.ts";

export type ObsidianWriteRequest = Extract<
  BrokerRequest,
  { action: "obsidian_write" }
>;

export type ObsidianVaultRoots = Readonly<Record<ObsidianVault, string>>;

const VAULT_LABELS: Readonly<Record<ObsidianVault, string>> = {
  main: "Main Vault",
  pinterest: "Pinterest",
};

const ALLOWED_EXTENSIONS = new Set([".md", ".markdown", ".canvas", ".txt"]);
const PREVIEW_CHAR_LIMIT = 4000;

export function defaultObsidianVaultRoots(
  homeDir = os.homedir(),
): ObsidianVaultRoots {
  return {
    main: path.join(homeDir, "Documents", "Main Vault"),
    pinterest: path.join(homeDir, "Documents", "Pinterest"),
  };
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
  readonly targetPath: string;
  readonly vaultLabel: string;
}> {
  const { normalized, topFolder } = validateRelativeObsidianPath(
    req.relativePath,
  );
  const rawRoot = vaultRoots[req.vault];
  const resolvedRoot = await realpath(rawRoot).catch(() =>
    path.resolve(rawRoot),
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
    targetPath: realCandidate,
    vaultLabel: VAULT_LABELS[req.vault],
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
): Promise<{
  readonly kind: "obsidian_write";
  readonly scopeKey: string;
  readonly summary: string;
  readonly risk: ApprovalRisk;
  readonly details: Record<string, unknown>;
}> {
  const target = await resolveValidatedVaultTarget(req, vaultRoots);
  const { existed, previousBytes } = await inspectTargetStat(target, req.mode);

  const verb =
    req.mode === "append" ? "Append to" : existed ? "Overwrite" : "Create";
  const newBytes = Buffer.byteLength(req.content, "utf8");
  const contentPreview = req.content.slice(0, PREVIEW_CHAR_LIMIT);
  const risk: ApprovalRisk =
    existed && req.mode === "overwrite" ? "medium" : "low";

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
  const resolvedRoot = await realpath(vaultRoots[req.vault]);
  const resolvedParent = await realpath(parentDir);
  const finalPath = path.join(resolvedParent, path.basename(target.targetPath));
  if (!isInsideRoot(finalPath, resolvedRoot)) {
    throw new Error("Target directory resolved outside Obsidian vault.");
  }

  const tmpPath = path.join(
    resolvedParent,
    `.iris-write-${crypto.randomUUID().slice(0, 8)}.tmp`,
  );
  await writeFile(tmpPath, finalContent, "utf8");
  await rename(tmpPath, finalPath);

  return {
    vault: req.vault,
    vaultLabel: target.vaultLabel,
    relativePath: target.normalizedRel,
    mode: req.mode,
    bytesWritten: Buffer.byteLength(finalContent, "utf8"),
    existed,
  };
}
