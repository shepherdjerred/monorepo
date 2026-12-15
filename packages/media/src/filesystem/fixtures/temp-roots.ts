import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export async function createTempMediaRoots(
  prefix: string,
  directories: string[],
) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  directories.push(directory);
  const roots = {
    downloads: path.join(directory, "downloads"),
    library: path.join(directory, "library"),
    control: path.join(directory, "control"),
  };
  for (const root of Object.values(roots)) await mkdir(root);
  return { directory, roots };
}
