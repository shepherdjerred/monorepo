import { cp, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { TEST_IDENTITY, TEST_IMAGES, testPipelineSteps } from "#test-identity";
import { cacheSourceSteps } from "#src/pipeline/source-cache.ts";
import { emitWorkflow } from "#src/pipeline/emit.ts";
import { trainGatesStep } from "#src/pipeline/lanes/train-gates.ts";
import { trainImageSmokeStep } from "#src/pipeline/lanes/train-image-smoke.ts";
import { publishCompactGolden } from "#src/checkout/compact-golden.ts";
import { git, verifyObjects } from "#src/checkout/git.ts";
import {
  COMPACT_GOLDEN,
  GOLDEN_MARKER,
  GoldenMarkerSchema,
} from "#src/checkout/golden.ts";
import { checkoutSource } from "#src/checkout/snapshot.ts";

const { join } = path;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "compact golden-"));
  roots.push(root);
  const workspace = join(root, "source #1");
  const staging = join(root, "staging");
  await mkdir(workspace);
  await git(workspace, ["init", "--quiet", "--initial-branch=main"]);
  await git(workspace, ["config", "user.name", "Golden"]);
  await git(workspace, ["config", "user.email", "golden@example.invalid"]);
  await git(workspace, ["remote", "add", "origin", join(root, "unavailable")]);
  for (const text of ["first", "second"]) {
    await Bun.write(join(workspace, "file"), text);
    await git(workspace, ["add", "file"]);
    await git(workspace, ["commit", "-qm", text]);
  }
  const commit = await git(workspace, ["rev-parse", "HEAD"]);
  const parent = await git(workspace, ["rev-parse", "HEAD^"]);
  await git(workspace, ["update-ref", "refs/remotes/origin/main", commit]);
  await cp(workspace, staging, { recursive: true });
  return {
    workspace,
    staging,
    commit,
    parent,
    store: join(staging, COMPACT_GOLDEN),
  };
}

test("publishes exactly one commit beside the golden's unchanged named history", async () => {
  const { workspace, staging, commit, parent, store } = await fixture();
  await Bun.write(join(store, "obsolete"), "an earlier generation");
  await publishCompactGolden(workspace, staging, commit);
  expect(await Bun.file(join(store, "obsolete")).exists()).toBe(false);
  expect(await verifyObjects(store, commit)).toBe(
    await git(workspace, ["rev-parse", "HEAD^{tree}"]),
  );
  expect(await git(store, ["show", `${commit}:file`])).toBe("second");
  expect(await git(store, ["rev-list", commit])).toBe(commit);
  await expect(git(store, ["cat-file", "-e", parent])).rejects.toThrow(
    "cat-file",
  );
  expect(await git(store, ["for-each-ref"])).toBe("");
  expect(await git(store, ["remote"])).toBe("");
  expect(await Bun.file(join(store, "objects/info/alternates")).exists()).toBe(
    false,
  );
  expect(await git(staging, ["rev-parse", "origin/main^"])).toBe(parent);
  expect(await git(staging, ["rev-parse", "--is-shallow-repository"])).toBe(
    "false",
  );
  const marker = { version: 1, commit };
  expect(GoldenMarkerSchema.parse(marker)).toEqual(marker);
  expect(GoldenMarkerSchema.parse({ ...marker, compact: true }).compact).toBe(
    true,
  );
  expect(() =>
    GoldenMarkerSchema.parse({ ...marker, compact: false }),
  ).toThrow();
});

test("refuses a different commit and an in-place publication", async () => {
  const { workspace, staging, commit, parent } = await fixture();
  await expect(
    publishCompactGolden(workspace, staging, parent),
  ).rejects.toThrow("selected commit");
  await expect(
    publishCompactGolden(workspace, workspace, commit),
  ).rejects.toThrow("separate staging");
});

test("never follows a link in place of the compact store", async () => {
  const { workspace, staging, commit, store } = await fixture();
  await symlink(join(workspace, ".git"), store);
  await expect(
    publishCompactGolden(workspace, staging, commit),
  ).rejects.toThrow("real directory");
  expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(commit);
});

async function published() {
  const { workspace, staging, commit, parent, store } = await fixture();
  await git(staging, ["remote", "set-url", "origin", workspace]);
  await publishCompactGolden(workspace, staging, commit);
  await Bun.write(
    join(staging, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit, compact: true }),
  );
  await Bun.write(join(staging, "node_modules/dep/index.js"), "installed");
  await Bun.write(join(workspace, "added"), "third");
  await git(workspace, ["add", "added"]);
  await git(workspace, ["commit", "-qm", "third"]);
  const target = await git(workspace, ["rev-parse", "HEAD"]);
  const input = {
    workspace: staging,
    repository: workspace,
    cache: join(workspace, "..", "cache"),
    tier: "proposal" as const,
    commit: target,
    compact: true,
  };
  return { input, parent, store, commit };
}

test("compact checkout preserves the index and dependencies, verifies the exact new tree and keeps its shallow boundary private", async () => {
  const { input, parent, commit } = await published();
  const { workspace, repository } = input;
  const before = await stat(join(workspace, "file"));
  let releases = 0;
  const result = await checkoutSource({
    ...input,
    releaseCommitLock: () => {
      releases += 1;
    },
  });
  expect(releases).toBe(1);
  expect(result).toMatchObject({
    compact: true,
    cache: "miss",
    published: false,
    goldenSha: commit,
    sourceSha: input.commit,
    tree: await git(repository, ["rev-parse", "HEAD^{tree}"]),
  });
  expect(await git(workspace, ["rev-parse", "HEAD"])).toBe(input.commit);
  expect(await git(workspace, ["rev-list", "HEAD"])).toBe(input.commit);
  expect(await git(workspace, ["for-each-ref"])).toBe("");
  await expect(git(workspace, ["cat-file", "-e", parent])).rejects.toThrow(
    "cat-file",
  );
  expect(await verifyObjects(workspace, input.commit)).toBe(result.tree);
  expect(
    await git(workspace, ["status", "--porcelain", "--untracked-files=no"]),
  ).toBe("");
  const after = await stat(join(workspace, "file"));
  expect(after.ino).toBe(before.ino);
  expect(await Bun.file(join(workspace, "added")).text()).toBe("third");
  expect(
    await Bun.file(join(workspace, "node_modules/dep/index.js")).text(),
  ).toBe("installed");
  expect(await Bun.file(join(workspace, GOLDEN_MARKER)).exists()).toBe(false);
});

test("a history reader keeps the named main ref and can still read its parent", async () => {
  const { input, parent } = await published();
  const result = await checkoutSource({ ...input, compact: false });
  expect(result.compact).toBe(false);
  expect(await git(input.workspace, ["rev-parse", "origin/main^"])).toBe(
    parent,
  );
});

test("older golden markers retain the full checkout even when the job requests compact objects", async () => {
  const { input, parent, commit } = await published();
  await Bun.write(
    join(input.workspace, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit }),
  );
  const result = await checkoutSource(input);
  expect(result.compact).toBe(false);
  expect(await git(input.workspace, ["rev-parse", "origin/main^"])).toBe(
    parent,
  );
});

test("strict fsck rejects a corrupt extra object in the compact store", async () => {
  const { input, store } = await published();
  await Bun.write(join(store, "objects/ab", "c".repeat(38)), "corrupt");
  await expect(checkoutSource(input)).rejects.toThrow("git fsck failed");
});

test("a private checkout skips the writer lock and cannot publish on a stale marker", async () => {
  const { input, commit } = await published();
  const unlocked = { ...input, readOnlyCache: true };
  await Bun.write(
    join(input.workspace, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit }),
  );
  await expect(checkoutSource(unlocked)).rejects.toThrow(
    "without a writer lock",
  );
  await expect(stat(input.cache)).rejects.toMatchObject({ code: "ENOENT" });
  await Bun.write(
    join(input.workspace, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit, compact: true }),
  );
  const result = await checkoutSource(unlocked);
  expect(result.compact).toBe(true);
  await expect(stat(input.cache)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a marked compact checkout rejects a mismatched boundary before using it", async () => {
  const { input, parent, store } = await published();
  await Bun.write(join(store, "shallow"), `${parent}\n`);
  await expect(checkoutSource(input)).rejects.toThrow(
    "differs from the marked checkout",
  );
});

test("compact checkouts refuse object alternates even when a full store is present", async () => {
  const { input, store } = await published();
  await Bun.write(
    join(store, "objects/info/alternates"),
    join(input.repository, ".git/objects"),
  );
  await expect(checkoutSource(input)).rejects.toThrow("external reference");
});

test("a train on an older golden keeps full history instead of taking the depth-one store", async () => {
  const { input, parent } = await published();
  const result = await checkoutSource({ ...input, compact: "train" });
  expect(result.compact).toBe(false);
  expect(await git(input.workspace, ["rev-parse", "origin/main^"])).toBe(
    parent,
  );
});

test("a train never silently replaces an absent marked pack", async () => {
  const { input, commit } = await published();
  await Bun.write(
    join(input.workspace, GOLDEN_MARKER),
    JSON.stringify({
      version: 1,
      commit,
      trainPack: { pack: "a".repeat(40), shallow: [commit] },
    }),
  );
  await expect(
    checkoutSource({ ...input, compact: "train" }),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("trusted trains request recent history only for checks with bounded history or deepening", () => {
  const steps = [
    ...testPipelineSteps(),
    trainGatesStep(TEST_IMAGES, TEST_IDENTITY.commit),
    trainImageSmokeStep(TEST_IMAGES, TEST_IDENTITY.commit),
  ];
  const options = {
    enabled: true,
    image: TEST_IMAGES.base,
    main: false,
    trustDomain: "trusted" as const,
    credentialless: false,
  };
  const train = cacheSourceSteps(steps, { ...options, mergeTrain: true });
  const recent = [
    "playwright-apps-e2e",
    "playwright-media-e2e",
    "pr-dryrun",
    "semgrep",
    "tofu-validate",
    "train-gates",
    "train-image-smoke",
  ];
  const pages = ["playwright-e2e", "verify"];
  const isolated = cacheSourceSteps(steps, {
    ...options,
    mergeTrain: true,
    trustDomain: "pull-request",
  });
  expect(isolated.some((step) => step.sourceCache?.compact === "train")).toBe(
    false,
  );
  expect(
    train
      .filter((step) => step.sourceCache?.compact === "train")
      .map((step) => step.key)
      .sort(),
  ).toEqual(recent);
  expect(isolated.some((step) => step.sourceCache?.compact === "pages")).toBe(
    false,
  );
  expect(
    train
      .filter((step) => step.sourceCache?.compact === "pages")
      .map((step) => step.key)
      .sort(),
  ).toEqual(pages);
  const compactKeys = train
    .filter((step) => step.sourceCache?.compact === true)
    .map((step) => step.key)
    .sort();
  expect(compactKeys).toEqual([
    "alert-dashboard-sqlite",
    "resume-build",
    "scout-design-audit-app-1",
    "scout-design-audit-app-2",
    "scout-design-audit-docs",
    "scout-design-audit-public",
    "trivy",
  ]);
  for (const key of [...recent, ...pages, "trivy"]) {
    const step = train.find((candidate) => candidate.key === key);
    if (step === undefined) throw new Error(`Missing ${key} fixture`);
    const workflow = z
      .object({
        clone: z.array(
          z.object({
            name: z.string(),
            environment: z.record(z.string(), z.string()).optional(),
          }),
        ),
      })
      .parse(parse(emitWorkflow(step, TEST_IDENTITY)));
    const clone = workflow.clone.find((child) => child.name === "clone");
    expect(clone?.environment?.["CI_SOURCE_COMPACT"]).toBe(
      recent.includes(key) ? "train" : pages.includes(key) ? "pages" : "true",
    );
  }
  for (const override of [
    {},
    { main: true },
    { main: true, mainPush: true, trustDomain: "pull-request" as const },
    { main: true, mainPush: true, credentialless: true },
    { main: true, mainPush: true, enabled: false },
    { main: false, mainPush: true },
    { mergeTrain: true, credentialless: true },
    { mergeTrain: true, enabled: false },
  ]) {
    const ordinary = cacheSourceSteps(steps, { ...options, ...override });
    expect(ordinary.some((step) => step.sourceCache?.compact)).toBe(false);
  }
});
