export type ClientSource = {
  readonly path: string;
  readonly content: string;
};

export type ServerSource = {
  readonly path: string;
  readonly content: string;
};

const CLIENT_SOURCE_PATTERNS = [
  "src/client/**/*.{ts,tsx}",
  "src/browser/**/*.{ts,tsx}",
  "client/**/*.{ts,tsx}",
] as const;

export const IGNORED_CLIENT_FILE =
  /\.(?:test|spec|test-support)\.|\/(?:test-router|test-mount|browser-harness)\.tsx$/;

export const IGNORED_SERVER_FILE =
  /\.(?:test|spec|test-support)\.|\/(?:client|browser)\//;

export async function readClientSources(
  root: string,
  directory: string,
): Promise<ClientSource[]> {
  const baseDir = `${root}/${directory}`;
  const seen = new Set<string>();
  const sources: ClientSource[] = [];
  for (const pattern of CLIENT_SOURCE_PATTERNS) {
    const glob = new Bun.Glob(pattern);
    for await (const relativePath of glob.scan({
      cwd: baseDir,
      onlyFiles: true,
    })) {
      const normalized = relativePath.replaceAll("\\", "/");
      if (seen.has(normalized) || IGNORED_CLIENT_FILE.test(normalized)) {
        continue;
      }
      seen.add(normalized);
      sources.push({
        path: `${directory}/${normalized}`,
        content: await Bun.file(`${baseDir}/${normalized}`).text(),
      });
    }
  }
  return sources;
}

export async function readServerSources(
  root: string,
  directory: string,
): Promise<ServerSource[]> {
  const baseDir = `${root}/${directory}`;
  const sources: ServerSource[] = [];
  const glob = new Bun.Glob("src/**/*.{ts,tsx}");
  for await (const relativePath of glob.scan({
    cwd: baseDir,
    onlyFiles: true,
  })) {
    const normalized = relativePath.replaceAll("\\", "/");
    const fullPath = `${directory}/${normalized}`;
    if (IGNORED_SERVER_FILE.test(fullPath)) {
      continue;
    }
    sources.push({
      path: fullPath,
      content: await Bun.file(`${baseDir}/${normalized}`).text(),
    });
  }
  return sources;
}
