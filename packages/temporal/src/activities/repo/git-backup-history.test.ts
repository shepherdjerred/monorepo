import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, expect, test } from "vitest";
import { GIT_BACKUP_CONFIG } from "#shared/reports/git-backup-report.ts";
import {
  createInMemoryBackupStore,
  createUpstreamBareRepoWithCommit,
  execGit,
} from "./git-backup-fixtures.ts";
import { pruneGitHistory } from "./git-backup-history.ts";
import { IncrementalManifestSchema } from "./git-backup-store.ts";
import { runGitBackupWithDependencies } from "./git-backup.ts";

const script = path.resolve(
  import.meta.dirname,
  "../../../../homelab/scripts/git-recovery/bundle_history.py",
);
const root = "example/project/";
const generations = `${root}v2/generations/`;
const temporary: string[] = [];

afterEach(async () => {
  for (const directory of temporary.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "git-history-"));
  temporary.push(directory);
  const main = await createUpstreamBareRepoWithCommit(directory, "project", {
    README: "original",
  });
  const wiki = await createUpstreamBareRepoWithCommit(
    directory,
    "project.wiki",
    { "Home.md": "wiki" },
  );
  const { store, objects, deletedKeys } = createInMemoryBackupStore();
  const mirrorRootDir = path.join(directory, "mirrors");
  const mirror = path.join(mirrorRootDir, "example/project.git");
  execGit(["clone", "--mirror", main.bareDir, mirror]);
  const lfs = path.join(mirror, "lfs/objects/aa/aa");
  await mkdir(lfs, { recursive: true });
  await writeFile(path.join(lfs, "a".repeat(64)), "LFS payload");
  const repo = {
    owner: "example",
    name: "project",
    fullName: "example/project",
    cloneUrl: main.bareDir,
    wikiCloneUrl: wiki.bareDir,
    hasWiki: true,
    hasIssues: true,
    archived: false,
    fork: false,
  };
  let minute = 0;
  let title = "Open issue";
  const backup = (enable = true) => {
    minute += 1;
    return runGitBackupWithDependencies({
      config: {
        ...GIT_BACKUP_CONFIG,
        keepSnapshots: 2,
        incrementalRepositories: enable ? [repo.fullName] : [],
      },
      historyScript: script,
      mirrorRootDir,
      readToken: () => Promise.resolve("fake-for-local-backup"),
      store: () => store,
      githubFetch: (url) =>
        Promise.resolve(
          Response.json(
            new URL(url).pathname.endsWith("/issues")
              ? [{ id: 1, number: 1, state: "open", title }]
              : [],
          ),
        ),
      discoverRepositories: () => Promise.resolve([repo]),
      hooks: {
        heartbeat: () => {
          /* local activity */
        },
      },
      now: () => new Date(Date.UTC(2026, 10, 25, 10, minute)),
    });
  };
  const latest = () => store.readLatest(repo.owner, repo.name);
  const capture = async () => {
    const run = await backup();
    expect(run.repositories).toMatchObject([{ status: "snapshotted" }]);
    return IncrementalManifestSchema.parse(await latest());
  };
  const commit = async (content: string) => {
    await writeFile(path.join(main.workDir, "README"), content);
    execGit(["commit", "-am", content], main.workDir);
    execGit(["push", "origin", "main"], main.workDir);
  };
  const restore = async (id: string) => {
    const archive = path.join(directory, "offline");
    for (const [key, bytes] of objects) {
      if (!key.startsWith(generations)) continue;
      const target = path.join(archive, key.slice(generations.length));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const destination = path.join(directory, "restore.git");
    await Bun.$`python3 -I ${script} restore ${archive} ${id} ${destination}`.quiet();
    return destination;
  };
  return {
    store,
    objects,
    deletedKeys,
    backup,
    latest,
    capture,
    commit,
    restore,
    main,
    updateIssue: () => {
      title = "Resolved";
    },
  };
}

test("retains full and incremental prerequisites and reused sidecars across ref deletion and issue-only changes", async () => {
  const f = await fixture();
  execGit(["branch", "temporary"], f.main.bareDir);
  const first = await f.backup(false);
  expect(first.snapshottedCount).toBe(1);
  const legacy = await f.latest();
  expect(legacy?.schemaVersion).toBe(1);
  const base = await f.capture();
  await f.commit("second");
  const delta = await f.capture();
  expect(delta.issuesKey).toBe(base.issuesKey);
  expect(delta.generationId).not.toBe(base.generationId);
  execGit(["branch", "-D", "temporary"], f.main.bareDir);
  const deletion = await f.capture();
  expect(deletion.generationId).not.toBe(delta.generationId);
  expect(
    f.objects.has(`${generations}${deletion.generationId}/objects.bundle`),
  ).toBe(false);
  f.updateIssue();
  const issue = await f.capture();
  expect(issue.generationId).toBe(deletion.generationId);
  expect(issue.issuesKey).not.toBe(base.issuesKey);
  expect(issue.lfsKey).toBe(base.lfsKey);
  expect(issue.wikiBundleKey).toBe(base.wikiBundleKey);
  for (const key of [
    issue.lfsKey,
    issue.wikiBundleKey,
    base.issuesKey,
    legacy?.bundleKey,
  ]) {
    expect(f.objects.has(key ?? "")).toBe(true);
  }
  expect(
    zstdDecompressSync(await f.store.readBytes(issue.issuesKey)).toString(),
  ).toContain("Resolved");
  expect(f.deletedKeys).toContain(
    `${root}v2/snapshots/${base.snapshotId}.json`,
  );
  expect(f.objects.has(`${root}v2/legacy-latest.json`)).toBe(true);
  const unchanged = await f.backup();
  expect(unchanged.unchangedCount).toBe(1);
  const restored = await f.restore(issue.generationId);
  const readme = await Bun.$`git -C ${restored} show HEAD:README`.quiet();
  expect(readme.text()).toBe("second");
  const removed =
    await Bun.$`git -C ${restored} branch --list temporary`.quiet();
  expect(removed.text()).toBe("");
  const rollback = await f.backup(false);
  expect(rollback.snapshottedCount).toBe(1);
  const latest = await f.latest();
  expect(latest?.schemaVersion).toBe(1);
  expect(
    f.objects.has(`${generations}${base.generationId}/objects.bundle`),
  ).toBe(true);
}, 30_000);

test("starts an independent full after six increments and only drops the previous chain after its final retained point expires", async () => {
  const f = await fixture();
  const base = await f.capture();
  const baseBundle = `${generations}${base.generationId}/objects.bundle`;
  for (let index = 1; index <= 7; index++) {
    await f.commit(`revision ${String(index)}`);
    await f.capture();
  }
  expect(f.objects.has(baseBundle)).toBe(true);
  f.updateIssue();
  const next = await f.capture();
  expect(f.objects.has(baseBundle)).toBe(false);
  const restored = await f.restore(next.generationId);
  const readme = await Bun.$`git -C ${restored} show HEAD:README`.quiet();
  expect(readme.text()).toBe("revision 7");
}, 30_000);

test("corrupt parent data cannot advance latest or expire recovery points", async () => {
  const f = await fixture();
  const base = await f.capture();
  await f.commit("delta");
  f.objects.set(
    `${generations}${base.generationId}/objects.bundle`,
    new Uint8Array([0]),
  );
  const run = await f.backup();
  expect(run.repositories).toMatchObject([
    {
      status: "failed",
      error: expect.stringContaining("Missing or damaged Git bundle"),
    },
  ]);
  expect(await f.latest()).toEqual(base);
  expect(f.deletedKeys).toEqual([]);
}, 15_000);

test("retention only deletes expired snapshot dependencies and leaves staged objects alone", async () => {
  const f = await fixture();
  const base = await f.capture();
  f.updateIssue();
  const current = await f.capture();
  const staged = [
    `${generations}${"a".repeat(64)}/manifest.json`,
    `${generations}${"a".repeat(64)}/objects.bundle`,
    `${root}v2/snapshots/2026-11-25T120000Z-0123456789ab.issues.json.zst`,
    `${root}v2/snapshots/2026-11-25T120000Z-0123456789ab.wiki.bundle.zst`,
  ];
  for (const key of staged) f.objects.set(key, new Uint8Array([1]));
  expect(await pruneGitHistory(f.store, current, 1)).toBe(2);
  expect(f.deletedKeys).toEqual([
    `${root}v2/snapshots/${base.snapshotId}.json`,
    base.issuesKey,
  ]);
  for (const key of staged) expect(f.objects.has(key)).toBe(true);
}, 15_000);

test("refuses retention if latest changed without changing the snapshot ID", async () => {
  const f = await fixture();
  const base = await f.capture();
  f.updateIssue();
  const current = await f.capture();
  const changed = {
    ...f.store,
    readLatest: () =>
      Promise.resolve({ ...current, issuesKey: base.issuesKey }),
  };
  await expect(pruneGitHistory(changed, current, 1)).rejects.toThrow(
    "latest pointer moved",
  );
  expect(f.deletedKeys).toEqual([]);
}, 15_000);
