import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  GitBackupLatestManifestSchema,
  type GitBackupLatestManifest,
  type GitBackupObjectStore,
} from "./git-backup-store.ts";

export function execGit(args: readonly string[], cwd?: string): void {
  const git = Bun.which("git");
  if (git === null) throw new Error("Git backup fixtures require git");
  const proc = Bun.spawnSync([git, ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env: {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${String(proc.exitCode)}): ${proc.stderr.toString()}`,
    );
  }
}

export async function createUpstreamBareRepoWithCommit(
  rootDir: string,
  name: string,
  files: Record<string, string>,
): Promise<{ bareDir: string; workDir: string }> {
  const bareDir = path.join(rootDir, "upstreams", `${name}.git`);
  const workDir = path.join(rootDir, "worktrees", name);
  await Bun.$`mkdir -p ${bareDir} ${workDir}`.quiet();
  execGit(["init", "--bare", "--initial-branch=main", bareDir]);
  execGit(["clone", bareDir, workDir]);
  execGit(["checkout", "-b", "main"], workDir);
  for (const [relPath, content] of Object.entries(files)) {
    const target = path.join(workDir, relPath);
    await Bun.$`mkdir -p ${path.dirname(target)}`.quiet();
    await writeFile(target, content, "utf8");
  }
  execGit(["add", "."], workDir);
  execGit(["commit", "-m", "Initial commit"], workDir);
  execGit(["push", "-u", "origin", "main"], workDir);
  return { bareDir, workDir };
}

export function createInMemoryBackupStore() {
  const objects = new Map<string, Uint8Array>();
  let putCalls = 0;
  const deletedKeys: string[] = [];

  const store: GitBackupObjectStore = {
    readBytes(key) {
      const bytes = objects.get(key);
      if (bytes === undefined) throw new Error(`Missing object ${key}`);
      return Promise.resolve(bytes);
    },
    async download(key, filePath) {
      await writeFile(filePath, await store.readBytes(key));
    },
    readLatest(owner, repo) {
      const raw = objects.get(`${owner}/${repo}/latest.json`);
      return raw === undefined
        ? Promise.resolve(undefined)
        : Promise.resolve(
            GitBackupLatestManifestSchema.parse(
              JSON.parse(Buffer.from(raw).toString("utf8")),
            ),
          );
    },
    writeLatest(manifest: GitBackupLatestManifest) {
      objects.set(
        `${manifest.owner}/${manifest.repo}/latest.json`,
        new Uint8Array(Buffer.from(JSON.stringify(manifest), "utf8")),
      );
      return Promise.resolve();
    },
    async putFile(key, filePath) {
      putCalls += 1;
      const bytes = await readFile(filePath);
      objects.set(key, new Uint8Array(bytes));
    },
    putBytes(key, body) {
      putCalls += 1;
      objects.set(key, new Uint8Array(body));
      return Promise.resolve();
    },
    listKeys(prefix) {
      const matching = [...objects.keys()]
        .filter((key) => key.startsWith(prefix))
        .toSorted();
      return Promise.resolve(matching);
    },
    deleteKeys(keys) {
      for (const key of keys) {
        objects.delete(key);
        deletedKeys.push(key);
      }
      return Promise.resolve();
    },
  };

  return {
    store,
    objects,
    deletedKeys,
    getPutCalls: () => putCalls,
  };
}
