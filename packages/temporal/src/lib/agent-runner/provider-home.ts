import { chmod, mkdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type ProviderHomeParentMode = {
  directories: readonly { directory: string; mode: number }[];
};

export async function prepareProviderHomeParent(
  home: string,
  providerUid: number | undefined,
): Promise<ProviderHomeParentMode | undefined> {
  const lifecycleDirectory = path.dirname(home);
  if (
    providerUid === undefined ||
    lifecycleDirectory === path.parse(lifecycleDirectory).root
  ) {
    return undefined;
  }
  await mkdir(lifecycleDirectory, { recursive: true, mode: 0o700 });
  const directories: { directory: string; mode: number }[] = [];
  try {
    const tempRoots = new Set([
      path.resolve(os.tmpdir()),
      "/tmp",
      "/private/tmp",
    ]);
    try {
      tempRoots.add(await realpath(os.tmpdir()));
    } catch {
      // ignore
    }

    let directory = lifecycleDirectory;
    for (;;) {
      const resolved = path.resolve(directory);
      if (tempRoots.has(resolved)) break;
      const directoryStat = await stat(directory);
      const mode = directoryStat.mode & 0o7777;
      const providerExecuteBit =
        providerUid === directoryStat.uid ? 0o100 : 0o001;
      if ((mode & providerExecuteBit) === 0) {
        await chmod(directory, mode | 0o111);
        directories.push({ directory, mode });
      }
      const parent = path.dirname(directory);
      if (parent === directory || tempRoots.has(path.resolve(parent))) break;
      directory = parent;
    }
  } catch (error: unknown) {
    await restoreProviderHomeParentMode({ directories });
    throw error;
  }
  return directories.length === 0 ? undefined : { directories };
}

export async function restoreProviderHomeParentMode(
  state: ProviderHomeParentMode | undefined,
): Promise<void> {
  if (state !== undefined) {
    for (const directory of state.directories) {
      await chmod(directory.directory, directory.mode);
    }
  }
}
