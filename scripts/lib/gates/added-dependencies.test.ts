import { expect, onTestFinished, test } from "vitest";
import { applyHermeticGitEnv, createGitFixture } from "../test-git.ts";
import { addedDependencyTargets } from "./knip.ts";

const directory = "packages/home/src/cdk";
const manifest = directory + "/package.json";

async function fixture(files: Record<string, string>) {
  const repo = await createGitFixture(files);
  const restore = applyHermeticGitEnv(repo.root);
  onTestFinished(async () => {
    restore();
    await repo.remove();
  });
  const base = repo.git("rev-parse", "HEAD");
  const scan = (directories = [directory]) =>
    addedDependencyTargets(
      repo.root,
      base,
      repo.git("diff", "--name-only", "--no-renames", base, "HEAD").split("\n"),
      directories.map((path) => ({ directory: path })),
    );
  return { ...repo, scan };
}

test("selects new names with no literal reference on the committed workspace", async () => {
  const repo = await fixture({
    [manifest]: JSON.stringify({
      dependencies: { bumped: "1", moved: "1" },
      devDependencies: { old: "1" },
      peerDependencies: { peer: "1" },
      optionalDependencies: { optional: "1" },
    }),
    [directory + "/README.md"]: "mentioned-in-docs",
    [directory + "/entry.ts"]: 'import "@pkg/used/subpath";',
    [directory + "/test/data.json"]: "aXb",
    "packages/elsewhere/entry.ts": 'import "a.b";',
  });
  await repo.put(
    manifest,
    JSON.stringify({
      dependencies: {
        bumped: "2",
        old: "2",
        peer: "2",
        "@pkg/used": "1",
        "mentioned-in-docs": "1",
        "a.b": "1",
      },
      devDependencies: {
        moved: "1",
        optional: "2",
        "@pkg/fresh": "2",
        "a.b": "2",
      },
      peerDependencies: { freshPeer: "1" },
      optionalDependencies: { freshOptional: "1" },
    }),
  );
  repo.commit("change dependencies");
  await repo.put(manifest, "{}");
  await repo.put(directory + "/entry.ts", 'import "a.b";');
  await repo.put(directory + "/untracked.ts", 'import "@pkg/fresh";');
  expect(await repo.scan()).toEqual([
    { directory, name: "a.b" },
    { directory, name: "@pkg/fresh" },
  ]);
});

test("ignores unregistered fixtures, new and deleted manifests and unsafe directories", async () => {
  const repo = await fixture({
    [manifest]: "{}",
    [directory + "/fixture/package.json"]: "{}",
    "packages/removed/package.json": "{}",
    "packages/[bad]/package.json": "{}",
  });
  const changed = JSON.stringify({ dependencies: { fresh: "1" } });
  await repo.put(directory + "/fixture/package.json", changed);
  await repo.put("packages/created/package.json", changed);
  await repo.put("packages/[bad]/package.json", changed);
  repo.git("rm", "--quiet", "packages/removed/package.json");
  repo.commit("change other manifests");
  expect(
    await repo.scan([
      directory,
      "packages/created",
      "packages/removed",
      "packages/[bad]",
    ]),
  ).toEqual([]);
});

test("leaves large candidate sets and broad manifest changes to CI", async () => {
  const directories = Array.from(
    { length: 9 },
    (_, i) => "packages/p" + String(i),
  );
  const paths = directories.map((d) => d + "/package.json");
  const repo = await fixture(
    Object.fromEntries(paths.map((file) => [file, "{}"])),
  );
  for (const file of paths)
    await repo.put(file, '{"dependencies":{"fresh":"1"}}');
  repo.commit("nine workspaces");
  expect(await repo.scan(directories)).toEqual([]);
  expect(await repo.scan(directories.slice(0, 8))).toHaveLength(8);
  const names = Array.from({ length: 13 }, (_, i) => ["new-" + String(i), "1"]);
  await repo.put(
    "packages/p0/package.json",
    JSON.stringify({ dependencies: Object.fromEntries(names) }),
  );
  repo.commit("thirteen names");
  expect(await repo.scan(["packages/p0"])).toEqual([]);
  await repo.put(
    "packages/p0/package.json",
    JSON.stringify({ dependencies: Object.fromEntries(names.slice(0, 12)) }),
  );
  repo.commit("twelve names");
  expect(await repo.scan(["packages/p0"])).toHaveLength(12);
});

test("leaves oversized manifests to CI before parsing their blobs", async () => {
  const repo = await fixture({ [manifest]: "{}" });
  await repo.put(manifest, "x".repeat(256 * 1024));
  repo.commit("oversized manifest");
  expect(await repo.scan()).toEqual([]);
});

test("propagates Git search errors", async () => {
  const repo = await fixture({ [manifest]: "{}" });
  await repo.put(manifest, '{"dependencies":{"fresh":"1"}}');
  repo.commit("new dependency");
  repo.git("config", "grep.patternType", "invalid");
  await expect(repo.scan()).rejects.toThrow("git grep failed");
});

test("rejects keys that cannot be searched as one literal name", async () => {
  const repo = await fixture({ [manifest]: "{}" });
  const dependencies = {
    "two\nnames": "1",
    "nul\0name": "1",
    ["x".repeat(215)]: "1",
  };
  await repo.put(manifest, JSON.stringify({ dependencies }));
  repo.commit("invalid name arguments");
  expect(await repo.scan()).toEqual([]);
});
