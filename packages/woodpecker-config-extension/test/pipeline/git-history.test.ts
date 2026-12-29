import { afterEach, expect, test } from "vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { draftPreflightStep } from "#src/pipeline/draft.ts";
import { checkoutSource } from "#src/checkout/snapshot.ts";
import { packTrainHistory } from "#src/checkout/train-pack.ts";
import { GOLDEN_MARKER } from "#src/checkout/golden.ts";
import {
  GIT_MAINTENANCE_OFF,
  goldenHistoryCommands,
  SHALLOW_HISTORY_DEPTH,
} from "#src/pipeline/git-history.ts";
import { playwrightSteps } from "#src/pipeline/lanes/playwright.ts";
import { trainGatesStep } from "#src/pipeline/lanes/train-gates.ts";
import { maintenanceSteps } from "#src/pipeline/maintenance.ts";
import { verifyCommands } from "#src/pipeline/steps.ts";
import { TEST_IMAGES } from "#test-identity";

const depth = `--depth=${SHALLOW_HISTORY_DEPTH.toString()}`;
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

const verify = verifyCommands({ remoteCache: false, publishHandoff: false });

test("both readers of train members retain history and validate the exact parent", () => {
  const base = "a".repeat(40);
  for (const commands of [
    verifyCommands({
      remoteCache: false,
      publishHandoff: false,
      mergeTrainBase: base,
    }),
    trainGatesStep(TEST_IMAGES, base).commands,
  ]) {
    expect(commands).toContain(
      `git fetch --no-tags ${depth} origin "$CI_COMMIT_SHA"`,
    );
    expect(commands).toContain(`test "$(git rev-parse HEAD^)" = ${base}`);
  }
});

test("every history fetch uses the depth the golden workspace holds, after maintenance is off", () => {
  const playwright = playwrightSteps(TEST_IMAGES)[0]?.commands ?? [];
  const draft = draftPreflightStep(TEST_IMAGES).commands;
  // The browser step runs its body through one diagnostics wrapper command.
  for (const commands of [verify, playwright, draft]) {
    const script = commands.join("\n");
    const fetches = script
      .split("\n")
      .flatMap((line) => line.match(/git fetch [^&;'\n]*/gu) ?? [])
      .filter((fetch) => !fetch.includes("--depth=2 "));
    expect(fetches.length).toBeGreaterThan(0);
    for (const fetch of fetches) expect(fetch).toContain(depth);
    expect(script).not.toMatch(/--depth=(?!100\b|2\b)\d+/u);
    const firstFetch = script.indexOf("git fetch");
    for (const off of GIT_MAINTENANCE_OFF) {
      expect(script).toContain(off);
      expect(script.indexOf(off)).toBeLessThan(firstFetch);
    }
  }
});

test("the golden refresh fetches full history by commit, names it, and compacts before publishing", () => {
  const commands = maintenanceSteps(TEST_IMAGES, "workspace-golden")[0]
    ?.commands;
  if (commands === undefined) throw new Error("golden step missing");
  // The history comes last, after every install the golden snapshots.
  const install = commands.findIndex((command) =>
    command.startsWith("uv sync"),
  );
  const publish = commands.findIndex((command) =>
    command.includes("publish-workspace-golden.ts"),
  );
  expect(commands.slice(install + 1, publish)).toEqual(goldenHistoryCommands());
  const golden = goldenHistoryCommands();
  // The golden keeps full history: its own fetch is never depth-limited, and
  // a shallow golden is completed rather than cut.
  const fetches = golden.filter((command) => command.includes("git fetch"));
  expect(fetches).toHaveLength(1);
  expect(fetches[0]).not.toContain("--depth");
  expect(fetches[0]).toContain("--unshallow");
  expect(golden).toEqual([
    ...GIT_MAINTENANCE_OFF,
    fetches[0],
    'git update-ref "refs/remotes/origin/$CI_REPO_DEFAULT_BRANCH" HEAD',
    "git reflog expire --expire=now --all",
    "if [ ! -f packages/woodpecker-config-extension/src/checkout/train-pack.ts ]; then git gc --prune=now --quiet; fi",
  ]);
});

const env = {
  PATH: Bun.env["PATH"],
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "CI fixture",
  GIT_AUTHOR_EMAIL: "ci@example.invalid",
  GIT_COMMITTER_NAME: "CI fixture",
  GIT_COMMITTER_EMAIL: "ci@example.invalid",
};

function run(
  args: string[],
  cwd: string,
  extra: Record<string, string> = {},
  input?: Uint8Array,
) {
  const child = Bun.spawnSync(args, {
    cwd,
    env: { ...env, HOME: cwd, ...extra },
    ...(input === undefined ? {} : { stdin: input }),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (child.exitCode !== 0)
    throw new Error(
      `${args.join(" ")}: ${new TextDecoder().decode(child.stderr)}`,
    );
  return new TextDecoder().decode(child.stdout).trim();
}

async function objectBytes(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) total += await objectBytes(entryPath);
    else {
      const info = await stat(entryPath);
      total += info.size;
    }
  }
  return total;
}

/**
 * An origin whose every commit rewrites a large, incompressible file, so the
 * history behind the tip costs real bytes to send.
 */
async function origin(root: string) {
  const repository = path.join(root, "origin");
  run(["git", "init", "--initial-branch=main", repository], root);
  const commit = async (name: string, payloadBytes = 256 * 1024) => {
    await writeFile(
      path.join(repository, "payload.bin"),
      crypto.getRandomValues(new Uint8Array(payloadBytes)),
    );
    await writeFile(path.join(repository, `${name}.txt`), name);
    run(["git", "add", "-A"], repository);
    run(["git", "commit", "-m", name], repository);
    return run(["git", "rev-parse", "HEAD"], repository);
  };
  return { repository, commit };
}

// Build long histories in a single Git process. Keep each commit's unique
// file and random payload, including the bytes behind the shallow boundary.
function extendHistory(repository: string, prefix: string, count: number) {
  const chunks: Uint8Array[] = [];
  for (let i = 1; i <= count; i++) {
    const name = `${prefix}-${i.toString()}`;
    const parent = i === 1 ? "from refs/heads/main^0\n" : "";
    const data = `data ${name.length.toString()}\n${name}\n`;
    chunks.push(
      Buffer.from(
        "commit refs/heads/main\ncommitter CI fixture <ci@example.invalid> now\n" +
          data +
          parent +
          `M 100644 inline ${name}.txt\n` +
          data +
          "M 100644 inline payload.bin\ndata 4096\n",
      ),
      crypto.getRandomValues(new Uint8Array(4096)),
      Buffer.from("\n\n"),
    );
  }
  run(
    ["git", "fast-import", "--date-format=now", "--quiet"],
    repository,
    {},
    Buffer.concat(chunks),
  );
  run(["git", "read-tree", "--reset", "-u", "main"], repository);
}

/** The golden is built the way checkout/snapshot.ts builds it, then refreshed. */
function buildGolden(
  root: string,
  repository: string,
  goldenCommit: string,
  golden: "history" | "depth-one",
) {
  const workspace = path.join(root, "workspace");
  run(["git", "init", "--quiet", workspace], root);
  run(
    ["git", "remote", "add", "origin", pathToFileURL(repository).href],
    workspace,
  );
  run(
    [
      "git",
      "fetch",
      "--no-tags",
      "--depth=1",
      "--no-filter",
      "origin",
      `+${goldenCommit}:`,
    ],
    workspace,
  );
  run(["git", "reset", "--hard", "--quiet", goldenCommit], workspace);
  if (golden === "history") {
    run(
      ["bash", "-euo", "pipefail", "-c", goldenHistoryCommands().join("\n")],
      workspace,
      {
        CI_REPO_DEFAULT_BRANCH: "main",
      },
    );
    // Every clone inherits this before its own first fetch.
    expect(run(["git", "config", "--get", "gc.auto"], workspace)).toBe("0");
    expect(run(["git", "config", "--get", "maintenance.auto"], workspace)).toBe(
      "false",
    );
  }
  return workspace;
}

async function recentPackFixture(
  prepare?: (repository: string) => Promise<void>,
) {
  const root = await mkdtemp(path.join(tmpdir(), "train-pack-"));
  roots.push(root);
  const { repository, commit } = await origin(root);
  await prepare?.(repository);
  const old = await commit("history", 4096);
  extendHistory(repository, "old", SHALLOW_HISTORY_DEPTH - 1);
  const seed = await commit("golden", 4096);
  const golden = buildGolden(root, repository, seed, "history");
  const trainPack = await packTrainHistory(golden, seed);
  const workspace = path.join(root, "clone");
  run(["cp", "-a", golden, workspace], root);
  await writeFile(
    path.join(workspace, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit: seed, trainPack }),
  );
  const input = {
    workspace,
    repository: pathToFileURL(repository).href,
    compact: "train" as const,
    cache: path.join(root, "cache"),
    readOnlyCache: true,
  };
  const git = (...args: string[]) => run(["git", ...args], workspace);
  return { repository, commit, old, seed, golden, input, git };
}

const wikiPages = "packages/docs/wiki/src/content/docs";
const scoutPages = "packages/scout-for-lol/packages/docs-site/src/content/docs";
const originalDate = "2001-01-01T00:00:00Z";
const revisedDate = "2002-02-02T00:00:00Z";

function commitPages(repository: string, date: string) {
  run(["git", "add", "-A"], repository);
  run(["git", "commit", "-m", date], repository, { GIT_COMMITTER_DATE: date });
}

async function pageHistoryFixture() {
  const fixture = await recentPackFixture(async (repository) => {
    for (const directory of [wikiPages, scoutPages]) {
      await mkdir(path.join(repository, directory), { recursive: true });
      await writeFile(path.join(repository, directory, "x.md"), "original");
    }
    await writeFile(path.join(repository, wikiPages, "old.mdx"), "retained");
    await writeFile(path.join(repository, scoutPages, "gone.md"), "removed");
    commitPages(repository, originalDate);
  });
  const { repository, commit } = fixture;
  await writeFile(path.join(repository, wikiPages, "x.md"), "revised");
  await rm(path.join(repository, scoutPages, "gone.md"));
  commitPages(repository, revisedDate);
  const reader = path.join(repository, "scripts/ci/verify/page-dates.ts");
  await mkdir(path.dirname(reader), { recursive: true });
  await writeFile(reader, "export {};");
  const head = await commit("push", 4096);
  // The default branch can advance after Woodpecker selects its commit.
  await writeFile(path.join(repository, scoutPages, "later.md"), "later");
  await commit("later", 4096);
  return { ...fixture, head };
}

test("page dates come from the exact push and survive dropping older history", async () => {
  const { input, git, old, head } = await pageHistoryFixture();
  const result = await checkoutSource({
    ...input,
    compact: "pages",
    tier: "main",
    commit: head,
  });
  expect(result).toMatchObject({
    compact: true,
    published: false,
    sourceSha: head,
  });
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("write-tree")).toBe(result.tree);
  expect(() => git("cat-file", "-e", old)).toThrow();
  git("fsck", "--strict", "--full", "--no-reflogs", head);
  const receipt = path.join(input.workspace, ".git", "ci-page-dates.json");
  expect(await Bun.file(receipt).json()).toEqual({
    version: 1,
    commit: head,
    wiki: {
      "src/content/docs/x.md": Date.parse(revisedDate),
      "src/content/docs/old.mdx": Date.parse(originalDate),
    },
    scout: { "src/content/docs/x.md": Date.parse(originalDate) },
  });
}, 60_000);

test("page checkout keeps exact dates with prepared inputs and an older golden", async () => {
  const { input, seed, head, git, old } = await pageHistoryFixture();
  await writeFile(
    path.join(input.workspace, GOLDEN_MARKER),
    JSON.stringify({ version: 1, commit: seed }),
  );
  const result = await checkoutSource({
    ...input,
    compact: "pages",
    tier: "main",
    commit: head,
    prepared: { root: input.cache, image: "test", profile: "browser" },
  });
  expect(result.compact).toBe(false);
  expect(git("cat-file", "-t", old)).toBe("commit");
  expect(
    await Bun.file(
      path.join(input.workspace, ".git", "ci-page-dates.json"),
    ).json(),
  ).toMatchObject({
    commit: head,
    wiki: { "src/content/docs/old.mdx": Date.parse(originalDate) },
  });
}, 60_000);

test("page checkout rejects a cold workspace before a shallow snapshot can mask missing history", async () => {
  const { input, head } = await pageHistoryFixture();
  await rm(path.join(input.workspace, GOLDEN_MARKER));
  await expect(
    checkoutSource({ ...input, compact: "pages", tier: "main", commit: head }),
  ).rejects.toThrow("Page checkout requires complete golden history");
}, 60_000);

test("page checkout rejects an incomplete golden even if the old objects exist", async () => {
  const { input, seed, head } = await pageHistoryFixture();
  await writeFile(path.join(input.workspace, ".git", "shallow"), `${seed}\n`);
  await expect(
    checkoutSource({ ...input, compact: "pages", tier: "main", commit: head }),
  ).rejects.toThrow("Golden history is incomplete");
}, 60_000);

test("a replay without the page date reader keeps its full golden history", async () => {
  const { input, git, old, commit } = await recentPackFixture();
  const head = await commit("historical", 4096);
  await checkoutSource({
    ...input,
    compact: "pages",
    tier: "main",
    commit: head,
  });
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(git("cat-file", "-t", old)).toBe("commit");
  const receipt = path.join(input.workspace, ".git", "ci-page-dates.json");
  expect(await Bun.file(receipt).exists()).toBe(false);
}, 60_000);

test("a train reuses only its recent pack and leaves the complete golden usable", async () => {
  const { repository, commit, old, seed, golden, input, git } =
    await recentPackFixture();
  const { workspace } = input;
  const g = (...args: string[]) => run(["git", ...args], golden);
  expect(g("rev-parse", "origin/main")).toBe(seed);
  expect(g("rev-parse", `HEAD~${SHALLOW_HISTORY_DEPTH.toString()}`)).toBe(old);
  expect(g("count-objects", "-v")).toContain("packs: 2\n");
  const objects = g("rev-list", "--objects", "--no-object-names", "HEAD").split(
    "\n",
  );
  expect(g("count-objects", "-v")).toContain(
    `in-pack: ${objects.length.toString()}\n`,
  );
  const base = await commit("main", 4096);
  run(["git", "checkout", "-b", "merge-train/example"], repository);
  const head = await commit("train", 4096);
  const result = await checkoutSource({
    ...input,
    commit: head,
    tier: "proposal",
  });
  expect(result).toMatchObject({
    compact: true,
    published: false,
    sourceSha: head,
  });
  expect(git("rev-parse", "origin/main")).toBe(seed);
  expect(git("rev-list", "--count", "origin/main")).toBe(
    SHALLOW_HISTORY_DEPTH.toString(),
  );
  expect(() => git("cat-file", "-e", old)).toThrow();
  const before = await objectBytes(path.join(workspace, ".git", "objects"));
  const commands = verifyCommands({
    remoteCache: false,
    publishHandoff: false,
    mergeTrainBase: base,
  });
  const start = commands.indexOf(GIT_MAINTENANCE_OFF[0]);
  const end = commands.findIndex((command) =>
    command.startsWith("export TURBO_CACHE="),
  );
  const output = run(
    [
      "bash",
      "-euo",
      "pipefail",
      "-c",
      [
        ...commands.slice(start, end),
        String.raw`printf "%s\n" "$CI_CHANGED_BASE" "$TURBO_SCM_BASE" "$TASKNOTES_COVERAGE_BASE"`,
      ].join("\n"),
    ],
    workspace,
    { CI_REPO_DEFAULT_BRANCH: "main", CI_COMMIT_SHA: head },
  );
  const written =
    (await objectBytes(path.join(workspace, ".git", "objects"))) - before;
  expect(output.split("\n")).toEqual([base, base, base]);
  expect(written).toBeLessThan(64 * 1024);
  expect(git("rev-parse", "HEAD^")).toBe(base);
  expect(git("rev-parse", "origin/main")).toBe(base);
  // A two-commit fetch makes the train parent a shallow boundary again.
  expect(git("merge-base", "HEAD", seed)).toBe(seed);
  expect(git("rev-list", "--count", "HEAD")).toBe(
    SHALLOW_HISTORY_DEPTH.toString(),
  );
  expect(git("diff", "--name-only", base, "HEAD")).toBe(
    "payload.bin\ntrain.txt",
  );
  git("fsck", "--strict", "--full", "--no-reflogs", head);
  g("fsck", "--strict", "--full", "--no-reflogs", seed);
}, 60_000);

test("a main browser checkout deepens past the recent pack for an older release base", async () => {
  const { repository, commit, old, seed, input, git } =
    await recentPackFixture();
  const unchanged = path.join(input.workspace, "history.txt");
  const original = await stat(unchanged);
  const head = await commit("push", 4096);
  const result = await checkoutSource({ ...input, commit: head, tier: "main" });
  expect(result).toMatchObject({
    compact: true,
    published: false,
    sourceSha: head,
  });
  expect(git("rev-parse", "origin/main")).toBe(seed);
  expect(git("write-tree")).toBe(result.tree);
  expect(git("status", "--porcelain")).toBe("");
  const retained = await stat(unchanged);
  expect(retained.ino).toBe(original.ino);
  expect(() => git("cat-file", "-e", old)).toThrow();

  // The browser selector deepens the exact push in bounded increments.
  // The first fetch must leave the release base outside the shallow history.
  git("fetch", "--no-tags", "--deepen=32", "origin", head);
  expect(() => git("merge-base", "--is-ancestor", old, head)).toThrow();
  git("fetch", "--no-tags", "--deepen=128", "origin", head);
  git("merge-base", "--is-ancestor", old, head);
  const diff = ["diff", "--name-only", "--no-renames", "-z", old, "HEAD"];
  expect(git(...diff)).toBe(run(["git", ...diff], repository));
  git("fsck", "--strict", "--full", "--no-reflogs", head);
  await expect(stat(input.cache)).rejects.toMatchObject({ code: "ENOENT" });
}, 60_000);

type ScenarioOptions = {
  readonly golden: "history" | "depth-one";
  /** The commit the step checks out: a pull request head, or the golden commit itself. */
  readonly checkout?: "pull-request" | "golden-commit";
  /** Commits main gains after the golden was built, before the pull request. */
  readonly mainAhead?: number;
};

async function scenario(options: ScenarioOptions) {
  const { golden, checkout = "pull-request", mainAhead = 2 } = options;
  const root = await mkdtemp(path.join(tmpdir(), "git-history-"));
  roots.push(root);
  const { repository, commit } = await origin(root);
  for (let index = 0; index < 8; index++)
    await commit(`old-${index.toString()}`);
  const goldenCommit = await commit("golden");
  const workspace = buildGolden(root, repository, goldenCommit, golden);
  // Main advances past the golden. A pull request branched from main two
  // commits before its tip, which is the golden itself when main moved twice.
  if (mainAhead > 10) extendHistory(repository, "main", mainAhead);
  else {
    for (let index = 1; index <= mainAhead; index++)
      await commit(`main-${index.toString()}`);
  }
  const target = run(["git", "rev-parse", "main"], repository);
  let head = goldenCommit;
  if (checkout === "pull-request") {
    run(["git", "checkout", "-b", "feature", "main~1"], repository);
    head = await commit("feature");
    run(["git", "checkout", "main"], repository);
  }
  const copy = path.join(root, "clone");
  run(["cp", "-R", workspace, copy], root);
  // checkout/snapshot.ts: an eager depth-one fetch of the requested commit.
  run(
    [
      "git",
      "fetch",
      "--no-tags",
      "--depth=1",
      "--no-filter",
      "origin",
      `+${head}:`,
    ],
    copy,
  );
  run(["git", "reset", "--hard", "--quiet", head], copy);
  const shallowFile = await readFile(
    path.join(copy, ".git", "shallow"),
    "utf8",
  );
  const shallowAfterCheckout = shallowFile.trim().split("\n");
  const before = await objectBytes(path.join(copy, ".git", "objects"));
  const start = verify.indexOf(GIT_MAINTENANCE_OFF[0]);
  const end = verify.findIndex((command) =>
    command.startsWith("export TURBO_CACHE="),
  );
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  const output = run(
    [
      "bash",
      "-euo",
      "pipefail",
      "-c",
      [
        ...verify.slice(start, end),
        'printf "%s\\n" "${CI_CHANGED_BASE-}"',
      ].join("\n"),
    ],
    copy,
    {
      CI_REPO_DEFAULT_BRANCH: "main",
      CI_PIPELINE_EVENT: "pull_request",
      CI_COMMIT_SHA: head,
      CI_COMMIT_TARGET_BRANCH: "main",
    },
  );
  const written =
    (await objectBytes(path.join(copy, ".git", "objects"))) - before;
  return {
    copy,
    output,
    written,
    tip: target,
    target,
    head,
    goldenCommit,
    shallowAfterCheckout,
  };
}

type Result = Awaited<ReturnType<typeof scenario>>;

/**
 * The predecessor is the pull request's merge base, and every commit the
 * changed-file diff walks is present, exactly as without the golden history.
 */
function expectSameCorrectness(result: Result, changed: string) {
  const base = run(
    ["git", "merge-base", result.head, result.target],
    result.copy,
  );
  expect(result.output.split("\n").at(-1)).toBe(base);
  expect(
    run(["git", "rev-parse", "refs/remotes/origin/main"], result.copy),
  ).toBe(result.target);
  expect(run(["git", "diff", "--name-only", base, "HEAD"], result.copy)).toBe(
    changed,
  );
  run(["git", "fsck", "--connectivity-only", "--no-dangling"], result.copy);
}

function commitCount(result: Result, ref: string) {
  return run(["git", "rev-list", "--count", ref], result.copy);
}

test("a clone of the golden fetches only commits newer than it, with the same history", async () => {
  const depthOne = await scenario({ golden: "depth-one" });
  const history = await scenario({ golden: "history" });

  // The history the golden carries is not sent again. The sixteen blobs behind
  // the golden are about 4 MiB; what remains is the two new main commits.
  expect(depthOne.written).toBeGreaterThan(1024 * 1024);
  expect(history.written).toBeLessThan(depthOne.written / 4);

  for (const result of [depthOne, history])
    expectSameCorrectness(result, "feature.txt\npayload.bin");
  expect(commitCount(history, "HEAD")).toBe(commitCount(depthOne, "HEAD"));
  expect(commitCount(history, "refs/remotes/origin/main")).toBe(
    commitCount(depthOne, "refs/remotes/origin/main"),
  );
}, 60_000);

test("the checkout's depth-one fetch of the golden commit makes it a boundary again but keeps the benefit", async () => {
  const depthOne = await scenario({
    golden: "depth-one",
    checkout: "golden-commit",
  });
  const history = await scenario({
    golden: "history",
    checkout: "golden-commit",
  });

  // The reviewer's concern, checked directly: the depth-one fetch of a commit
  // the golden already holds rewrites .git/shallow to that commit alone.
  expect(history.shallowAfterCheckout).toEqual([history.goldenCommit]);

  // The objects behind the boundary are still in the object store, and the
  // golden's origin/main names the tip, so negotiation still finds them: only
  // the two new main commits are sent.
  expect(history.written).toBeLessThan(depthOne.written / 4);
  for (const result of [depthOne, history]) expectSameCorrectness(result, "");
}, 60_000);

test("a main more than one fetch depth ahead of the golden stays correct and costs no more than without it", async () => {
  const mainAhead = SHALLOW_HISTORY_DEPTH + 5;
  const depthOne = await scenario({ golden: "depth-one", mainAhead });
  const history = await scenario({ golden: "history", mainAhead });

  // The golden's tip is past the window, so nothing it holds is negotiated for
  // free. Transfer is the window itself either way, within pack-header noise.
  expect(history.written).toBeLessThan(depthOne.written * 1.1);
  expect(history.written).toBeGreaterThan(depthOne.written * 0.9);

  // The pull request branched inside the window, so the merge base is found
  // and the changed files are those the pull request made.
  for (const result of [depthOne, history])
    expectSameCorrectness(result, "feature.txt\npayload.bin");
  expect(commitCount(history, "HEAD")).toBe(commitCount(depthOne, "HEAD"));
}, 120_000);

/** Packs a clone's later fetch leaves behind, with repacking forced to be eager. */
async function packsAfterLaterFetch(golden: "history" | "depth-one") {
  const root = await mkdtemp(path.join(tmpdir(), "git-history-"));
  roots.push(root);
  const { repository, commit } = await origin(root);
  for (let index = 0; index < 4; index++)
    await commit(`old-${index.toString()}`);
  const goldenCommit = await commit("golden");
  const workspace = buildGolden(root, repository, goldenCommit, golden);
  const clone = path.join(root, "clone");
  run(["cp", "-R", workspace, clone], root);
  // Any step's own `git fetch` may run automatic maintenance. Make a second pack
  // enough to trigger it, in the foreground, unless the clone turned it off.
  // Each fetch below writes its own pack.
  for (const setting of [
    ["gc.autoPackLimit", "1"],
    ["fetch.unpackLimit", "1"],
    ["gc.autoDetach", "false"],
    ["maintenance.autoDetach", "false"],
  ] as const)
    run(["git", "config", setting[0], setting[1]], clone);
  for (const name of ["main-1", "main-2"]) {
    await commit(name);
    run(["git", "fetch", "--no-tags", "--depth=1", "origin", "main"], clone);
  }
  const entries = await readdir(path.join(clone, ".git", "objects", "pack"));
  const packs = entries.filter((name) => name.endsWith(".pack")).length;
  return { packs, clone };
}

test("a clone of the golden inherits maintenance off, so a later fetch never repacks it", async () => {
  const without = await packsAfterLaterFetch("depth-one");
  const inherited = await packsAfterLaterFetch("history");
  // Without the golden's settings the second pack triggers an automatic
  // repack back to one; with them the fetch's pack is simply added.
  expect(without.packs).toBe(1);
  expect(run(["git", "config", "--get", "gc.auto"], inherited.clone)).toBe("0");
  expect(inherited.packs).toBeGreaterThan(1);
}, 60_000);

/** Objects reachable from every ref: what a complete history costs. */
function reachableObjects(repository: string) {
  return Number(
    run(
      ["bash", "-c", "git rev-list --objects --all | wc -l"],
      repository,
    ).trim(),
  );
}

test("the golden refresh keeps full history whether the golden arrives shallow or complete", async () => {
  for (const arrival of ["shallow", "complete"] as const) {
    const root = await mkdtemp(path.join(tmpdir(), "git-history-"));
    roots.push(root);
    const { repository, commit } = await origin(root);
    await commit("old-0", 4096);
    extendHistory(repository, "old", 149);
    const goldenCommit = await commit("golden");
    const workspace = path.join(root, "workspace");
    const url = pathToFileURL(repository).href;
    if (arrival === "shallow") {
      // The source-cache checkout's depth-one fetch.
      run(["git", "init", "--quiet", workspace], root);
      run(["git", "remote", "add", "origin", url], workspace);
      run(
        [
          "git",
          "fetch",
          "--no-tags",
          "--depth=1",
          "origin",
          `+${goldenCommit}:`,
        ],
        workspace,
      );
      run(["git", "reset", "--hard", "--quiet", goldenCommit], workspace);
    } else {
      run(["git", "clone", "--quiet", "--no-local", url, workspace], root);
    }
    // Main moves on after the golden's commit; the refresh is for the commit
    // the golden holds.
    await commit("newer");
    const before = reachableObjects(workspace);
    run(
      ["bash", "-euo", "pipefail", "-c", goldenHistoryCommands().join("\n")],
      workspace,
      {
        CI_REPO_DEFAULT_BRANCH: "main",
      },
    );
    // Complete: no shallow file, every commit up to the golden's, and no object
    // pruned by the gc that follows the fetch.
    await expect(
      stat(path.join(workspace, ".git", "shallow")),
    ).rejects.toThrow();
    expect(run(["git", "rev-list", "--count", goldenCommit], workspace)).toBe(
      "151",
    );
    expect(reachableObjects(workspace)).toBeGreaterThanOrEqual(before);
    expect(reachableObjects(workspace)).toBe(
      Number(
        run(
          ["bash", "-c", `git rev-list --objects ${goldenCommit} | wc -l`],
          repository,
        ).trim(),
      ),
    );
    run(["git", "fsck", "--full", "--no-dangling"], workspace);
  }
}, 120_000);
