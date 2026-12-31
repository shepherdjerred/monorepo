import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

const OUTPUT_FLAG_NAMES = new Set(["-o", "--out", "--output", "--out-dir"]);

async function isSymlink(file: string): Promise<boolean> {
  try {
    const entry = await lstat(file);
    return entry.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Where a write to the path would land; null when that cannot be known. */
async function resolveSafeTargetPath(
  rawPath: string,
  baseDir: string,
): Promise<string | null> {
  const abs = path.resolve(baseDir, rawPath);
  try {
    // An existing target may itself be a link out of the allowed roots.
    return await realpath(abs);
  } catch {
    // A dangling link would create its target, wherever that is.
    if (await isSymlink(abs)) return null;
    // A new file: resolve the directory it will be created in.
  }
  const parent = path.dirname(abs);
  try {
    const resolvedParent = await realpath(parent);
    return path.join(resolvedParent, path.basename(abs));
  } catch {
    return abs;
  }
}

function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function extractOutputPaths(args: readonly string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (OUTPUT_FLAG_NAMES.has(token)) {
      const next = args[i + 1];
      if (next !== undefined) paths.push(next);
      i += 1;
      continue;
    }
    for (const prefix of ["--out=", "--output=", "--out-dir="]) {
      if (token.startsWith(prefix)) {
        paths.push(token.slice(prefix.length));
      }
    }
  }
  return paths;
}

/**
 * The first output path of a host CLI that leaves the allowed folders, or
 * null. Host CLIs run outside Seatbelt, so nothing else confines their writes.
 */
export async function findOutputOutsideRoots(
  args: readonly string[],
  workspaceDir: string,
  extraRoots: readonly string[],
): Promise<string | null> {
  const outPaths = extractOutputPaths(args);
  if (outPaths.length === 0) return null;
  const resolvedRoots = await Promise.all(
    [workspaceDir, ...extraRoots].map((root) =>
      resolveSafeTargetPath(root, "/"),
    ),
  );
  const allowedRoots = resolvedRoots.filter((root) => root !== null);
  for (const outPath of outPaths) {
    const resolved = await resolveSafeTargetPath(outPath, workspaceDir);
    if (
      resolved === null ||
      !allowedRoots.some((root) => isInsideRoot(resolved, root))
    ) {
      return outPath;
    }
  }
  return null;
}
