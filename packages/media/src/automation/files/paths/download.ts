import nodePath from "node:path";
import { lstat, realpath } from "node:fs/promises";
import { FileGuardError } from "#automation/files/types.ts";

export async function safeDownloadPath(
  root: string,
  savePath: string,
  name: string,
): Promise<{ relative: string; absolute: string }> {
  if (
    nodePath.isAbsolute(name) ||
    name
      .split(/[\\/]/u)
      .some((part) => part === ".." || part === "" || part === ".")
  )
    throw new FileGuardError("download_path_unsafe");
  const absolute = nodePath.resolve(savePath, name);
  const relative = nodePath.relative(root, absolute);
  if (
    relative === ".." ||
    relative.startsWith(`..${nodePath.sep}`) ||
    nodePath.isAbsolute(relative) ||
    (await realpath(absolute)) !== absolute ||
    (await realpath(root)) !== nodePath.resolve(root)
  )
    throw new FileGuardError("download_path_unsafe");
  const file = await lstat(absolute);
  if (!file.isFile()) throw new FileGuardError("download_not_regular");
  return { relative, absolute };
}
