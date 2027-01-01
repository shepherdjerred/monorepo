import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertRemoteBranchIsOurs,
  changedFilesInPaths,
  runCommand,
  fetchGeneratedRemoteBranch,
  pushGeneratedBranch,
  pushOwnedGeneratedCommit,
} from "./scout-season-refresh-git.ts";

let gitConfigDir: string | undefined;

beforeAll(async () => {
  gitConfigDir = await mkdtemp(path.join(tmpdir(), "scout-git-config-"));
  const config = path.join(gitConfigDir, "gitconfig");
  await writeFile(config, "[core]\n\tfsmonitor = false\n");
  // The activities and fixture commands both inherit this process-local config.
  // Host fsmonitor, hooks, and signing settings must not affect disposable repos.
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (gitConfigDir !== undefined) {
    await rm(gitConfigDir, { recursive: true, force: true });
  }
});

async function observedRemote(repoDir: string, branch: string) {
  return {
    repoDir,
    branch,
    expectedRemoteSha: await runCommand(
      ["git", "rev-parse", `refs/remotes/origin/${branch}`],
      { cwd: repoDir },
    ),
  };
}

// These tests drive `changedFilesInPaths` against a REAL git repository rather
// than feeding a hand-written string to the parser.
//
// That distinction is the whole point. The pure-parser unit tests in
// shared/porcelain.test.ts all passed for months while this function returned
// mangled paths in production, because the defect was the interaction between
// `runCommand`'s default `stdout.trim()` and porcelain v1's leading-space
// status code — a seam no parser-only test can reach. Two bot PRs (#1709,
// #1971) shipped `ackages/scout-for-lol/...` and a permanently-dead
// timestamp-only suppression before anyone noticed.
describe("changedFilesInPaths (real git repo)", () => {
  let repoDir: string;

  beforeEach(async () => {
    repoDir = await mkdtemp(path.join(tmpdir(), "porcelain-seam-"));
    await runCommand(["git", "init", "-q", "."], { cwd: repoDir });
    await runCommand(["git", "config", "user.email", "test@example.com"], {
      cwd: repoDir,
    });
    await runCommand(["git", "config", "user.name", "Test"], { cwd: repoDir });
    await mkdir(path.join(repoDir, "public"), { recursive: true });
    await mkdir(path.join(repoDir, "src"), { recursive: true });
    await Bun.write(`${repoDir}/public/img.png`, "original");
    await Bun.write(`${repoDir}/src/index.json`, "original");
    await runCommand(["git", "add", "public", "src"], { cwd: repoDir });
    await runCommand(["git", "commit", "-qm", "init"], { cwd: repoDir });
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  test("a single worktree-modified file keeps its first character", async () => {
    // The regression: git reports ` M src/index.json` and a whole-output trim
    // used to turn this into "rc/index.json".
    await Bun.write(`${repoDir}/src/index.json`, "changed");

    const files = await changedFilesInPaths(repoDir, ["public", "src"]);

    expect(files).toEqual(["src/index.json"]);
  });

  test("an equality guard against a known path matches", async () => {
    // Exactly the shape of scout-showcase-refresh's timestamp-only
    // suppression, which could never fire while the first path was mangled.
    const assetIndex = "src/index.json";
    await Bun.write(`${repoDir}/${assetIndex}`, "changed");

    const files = await changedFilesInPaths(repoDir, ["public", "src"]);

    expect(files.length === 1 && files[0] === assetIndex).toBe(true);
  });

  test("only the first line was ever affected, so multi-file listings prove it too", async () => {
    await Bun.write(`${repoDir}/public/img.png`, "changed");
    await Bun.write(`${repoDir}/src/index.json`, "changed");

    const files = await changedFilesInPaths(repoDir, ["public", "src"]);

    // git sorts by path, so public/ precedes src/ — the mangled one was first.
    expect(files).toEqual(["public/img.png", "src/index.json"]);
  });

  test("staged and untracked paths parse whole", async () => {
    await Bun.write(`${repoDir}/src/index.json`, "changed");
    await runCommand(["git", "add", "src/index.json"], { cwd: repoDir });
    await Bun.write(`${repoDir}/public/new.png`, "brand new");

    const files = await changedFilesInPaths(repoDir, ["public", "src"]);

    // git lists tracked changes first and untracked (`??`) entries last, so
    // this is NOT path-sorted overall.
    expect(files).toEqual(["src/index.json", "public/new.png"]);
  });

  test("a clean tree reports no changed files", async () => {
    expect(await changedFilesInPaths(repoDir, ["public", "src"])).toEqual([]);
  });

  test("a changelog-style membership check matches (season-refresh's guard)", async () => {
    // scout-season-refresh gates a prettier run on
    // `files.includes(CHANGELOG_FILE)`; when the changelog is the only dirty
    // file it was the mangled first entry and the guard silently missed.
    const changelog = "src/index.json";
    await Bun.write(`${repoDir}/${changelog}`, "changed");

    const files = await changedFilesInPaths(repoDir, ["public", "src"]);

    expect(files.includes(changelog)).toBe(true);
  });
});

// This guard exists because a bot force-push can DESTROY a human's commit, so
// it is driven against real repositories with a real remote rather than mocked
// git output. The bug it prevents is invisible to any test that stubs git:
// `openSeasonRefreshPr` builds its commit with `git checkout -B` from a fresh
// main clone, so the fetched `origin/<branch>` is never a base and
// `--force-with-lease` — which only proves the REF has not moved — happily
// replaces content it never saw.
/** Commit `file` in `dir` authored by `email`, without touching repo config. */
async function commitAs(
  dir: string,
  email: string,
  file: string,
  body: string,
): Promise<void> {
  await Bun.write(`${dir}/${file}`, body);
  await runCommand(["git", "add", "--", file], { cwd: dir });
  await runCommand(
    [
      "git",
      "-c",
      `user.email=${email}`,
      "-c",
      "user.name=X",
      "commit",
      "-qm",
      `edit ${file}`,
    ],
    { cwd: dir },
  );
}

async function assertConcurrentUpdateIsPreserved(
  repoDir: string,
  remoteDir: string,
  branch: string,
  bot: string,
): Promise<void> {
  const expectedRemoteSha = await fetchGeneratedRemoteBranch({
    repoDir,
    branch,
    gitEnv: {},
  });
  expect(expectedRemoteSha).toMatch(/^[0-9a-f]{40}$/);
  await commitAs(repoDir, bot, "catalog.json", "regenerated");
  const concurrentClone = await mkdtemp(
    path.join(tmpdir(), "branch-guard-race-"),
  );
  try {
    await runCommand(
      ["git", "clone", "-q", "--branch", branch, remoteDir, "."],
      { cwd: concurrentClone },
    );
    await commitAs(concurrentClone, bot, "catalog.json", "concurrent proposal");
    await runCommand(["git", "push", "origin", branch], {
      cwd: concurrentClone,
    });
    await fetchGeneratedRemoteBranch({ repoDir, branch, gitEnv: {} });
    await expect(
      pushOwnedGeneratedCommit({
        repoDir,
        branch,
        gitEnv: {},
        expectedRemoteSha,
      }),
    ).rejects.toThrow(/remote-lease-rejected/);
    expect(
      await runCommand(["git", "show", `origin/${branch}:catalog.json`], {
        cwd: repoDir,
      }),
    ).toBe("concurrent proposal");
  } finally {
    await rm(concurrentClone, { recursive: true, force: true });
  }
}

async function assertOperatorChangeRefused({
  repoDir,
  branch,
  bot,
  operatorClone,
  force,
}: {
  repoDir: string;
  branch: string;
  bot: string;
  operatorClone: string;
  force: boolean;
}): Promise<void> {
  const pushFlag = force ? "-qf" : "-q";
  await runCommand(["git", "push", pushFlag, "origin", branch], {
    cwd: operatorClone,
  });
  await rm(operatorClone, { recursive: true, force: true });
  await runCommand(
    [
      "git",
      "fetch",
      "-q",
      "origin",
      `refs/heads/${branch}:refs/remotes/origin/${branch}`,
      "--force",
    ],
    { cwd: repoDir },
  );
  await commitAs(repoDir, bot, "catalog.json", "bot proposal");

  const observed = await observedRemote(repoDir, branch);
  await expect(assertRemoteBranchIsOurs(observed)).rejects.toThrow(
    /jerred@sjer\.red/,
  );
  // A background fetch must not hide the human edit from the ownership scan
  // while the push still protects the previously observed commit.
  await runCommand(
    [
      "git",
      "update-ref",
      `refs/remotes/origin/${branch}`,
      "refs/remotes/origin/main",
    ],
    { cwd: repoDir },
  );
  await expect(assertRemoteBranchIsOurs(observed)).rejects.toThrow(
    /jerred@sjer\.red/,
  );
}

async function seedGeneratedRemote(
  remoteDir: string,
  branch: string,
  bot: string,
): Promise<void> {
  const seed = await mkdtemp(path.join(tmpdir(), "branch-guard-seed-"));
  try {
    await runCommand(["git", "clone", "-q", remoteDir, "."], { cwd: seed });
    await commitAs(seed, bot, "catalog.json", "original");
    await commitAs(seed, "jerred@sjer.red", "readme.md", "main history");
    await commitAs(seed, "jerred@sjer.red", "readme.md", "new main history");
    await runCommand(["git", "branch", "-M", "main"], { cwd: seed });
    await runCommand(["git", "push", "-q", "origin", "main"], { cwd: seed });
    await runCommand(["git", "checkout", "-qB", branch], { cwd: seed });
    await commitAs(seed, bot, "catalog.json", "bot proposal");
    await runCommand(["git", "push", "-q", "origin", branch], { cwd: seed });
  } finally {
    await rm(seed, { recursive: true, force: true });
  }
}

describe("assertRemoteBranchIsOurs (real remote)", () => {
  const BOT = "ci@sjer.red";
  const BRANCH = "chore/proposal";
  let remoteDir: string;
  let repoDir: string;

  beforeEach(async () => {
    remoteDir = await mkdtemp(path.join(tmpdir(), "branch-guard-remote-"));
    await runCommand(["git", "init", "-q", "--bare", "."], { cwd: remoteDir });

    // A seed clone stands in for the previous run: it publishes main and the
    // bot's proposal branch.
    await seedGeneratedRemote(remoteDir, BRANCH, BOT);

    // The bot's own working clone: main only, exactly as the activities clone it.
    repoDir = await mkdtemp(path.join(tmpdir(), "branch-guard-bot-"));
    await runCommand(
      [
        "git",
        "clone",
        "-q",
        "--branch",
        "main",
        "--single-branch",
        "--depth",
        "1",
        pathToFileURL(remoteDir).href,
        ".",
      ],
      { cwd: repoDir },
    );
    await fetchGeneratedRemoteBranch({ repoDir, branch: BRANCH, gitEnv: {} });
    await runCommand(["git", "checkout", "-qB", BRANCH], { cwd: repoDir });
  });

  afterEach(async () => {
    await rm(remoteDir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  });

  test("permits replacing the bot's own proposal, even with new content", async () => {
    // The common case, and the one a tree comparison would have broken: a
    // branch whose name is stable across runs legitimately carries different
    // content each time.
    await commitAs(repoDir, BOT, "catalog.json", "regenerated, different");

    await assertRemoteBranchIsOurs(await observedRemote(repoDir, BRANCH));
  });

  test("discovers a branch without a PR and protects the observed SHA after a tracking-ref refresh", async () => {
    await assertConcurrentUpdateIsPreserved(repoDir, remoteDir, BRANCH, BOT);
  });

  test("an absent branch lease refuses a concurrently created branch", async () => {
    const branch = "chore/new-proposal";
    const expectedRemoteSha = await fetchGeneratedRemoteBranch({
      repoDir,
      branch,
      gitEnv: {},
    });
    expect(expectedRemoteSha).toBeUndefined();
    await runCommand(["git", "push", "origin", `HEAD:refs/heads/${branch}`], {
      cwd: repoDir,
    });
    await commitAs(repoDir, BOT, "catalog.json", "new proposal");
    await expect(
      pushGeneratedBranch({ repoDir, branch, gitEnv: {}, expectedRemoteSha }),
    ).rejects.toThrow(/remote-lease-rejected/);
  });

  test("permits an unchanged regeneration", async () => {
    await commitAs(repoDir, BOT, "catalog.json", "bot proposal");

    await assertRemoteBranchIsOurs(await observedRemote(repoDir, BRANCH));
  });

  test("refuses when an operator has committed to the branch", async () => {
    // The real scenario: someone records an adjudication on the open PR.
    const operatorClone = await mkdtemp(
      path.join(tmpdir(), "branch-guard-op-"),
    );
    await runCommand(
      [
        "git",
        "clone",
        "-q",
        "--branch",
        BRANCH,
        "--single-branch",
        remoteDir,
        ".",
      ],
      { cwd: operatorClone },
    );
    await commitAs(
      operatorClone,
      "jerred@sjer.red",
      "catalog.json",
      "human adjudication",
    );
    // The bot re-fetches and regenerates, as the next scheduled run would.
    await assertOperatorChangeRefused({
      repoDir,
      branch: BRANCH,
      bot: BOT,
      operatorClone,
      force: false,
    });
  });

  test("refuses human edits beneath a later bot-authored tip", async () => {
    const operatorClone = await mkdtemp(
      path.join(tmpdir(), "branch-guard-mixed-"),
    );
    await runCommand(
      ["git", "clone", "-q", "--branch", BRANCH, remoteDir, "."],
      { cwd: operatorClone },
    );
    await commitAs(
      operatorClone,
      "jerred@sjer.red",
      "catalog.json",
      "human adjudication",
    );
    await commitAs(operatorClone, BOT, "catalog.json", "later bot commit");
    await assertOperatorChangeRefused({
      repoDir,
      branch: BRANCH,
      bot: BOT,
      operatorClone,
      force: false,
    });
  });

  test("refuses an amended commit, where the bot is still the author", async () => {
    // `git commit --amend` preserves the ORIGINAL author and records the
    // amender only as committer. Editing the generated commit in place is the
    // most natural way to tweak a proposal, and an author-only check waves it
    // straight through while destroying exactly the work it should protect.
    const operatorClone = await mkdtemp(
      path.join(tmpdir(), "branch-guard-amend-"),
    );
    await runCommand(
      [
        "git",
        "clone",
        "-q",
        "--branch",
        BRANCH,
        "--single-branch",
        remoteDir,
        ".",
      ],
      { cwd: operatorClone },
    );
    await Bun.write(`${operatorClone}/catalog.json`, "human adjudication");
    await runCommand(["git", "add", "--", "catalog.json"], {
      cwd: operatorClone,
    });
    await runCommand(
      [
        "git",
        "-c",
        "user.email=jerred@sjer.red",
        "-c",
        "user.name=Jerred",
        "commit",
        "-q",
        "--amend",
        "--no-edit",
      ],
      { cwd: operatorClone },
    );
    // The amend kept the bot as author — the exact condition that fooled the
    // author-only check.
    const author = await runCommand(
      ["git", "log", "-1", "--format=%ae", "HEAD"],
      { cwd: operatorClone },
    );
    expect(author).toBe(BOT);
    await assertOperatorChangeRefused({
      repoDir,
      branch: BRANCH,
      bot: BOT,
      operatorClone,
      force: true,
    });
  });

  test("recognises itself when GIT_AUTHOR_EMAIL overrides the repo config", async () => {
    // GIT_AUTHOR_EMAIL is the bot identity supplied to repository activities
    // that commit, and the env var beats `git config user.email`. Comparing
    // against a hardcoded address would make the bot fail to recognise its own
    // commits and block every run forever.
    const deployBot = "deploy-bot@sjer.red";
    const seed = await mkdtemp(path.join(tmpdir(), "branch-guard-seed2-"));
    await runCommand(
      ["git", "clone", "-q", "--branch", "main", remoteDir, "."],
      { cwd: seed },
    );
    // Publish a proposal generated from main under the overridden identity;
    // mixed ownership in unmerged history is deliberately refused above.
    await runCommand(["git", "checkout", "-qB", BRANCH, "origin/main"], {
      cwd: seed,
    });
    await commitAs(
      seed,
      deployBot,
      "catalog.json",
      "earlier run under env identity",
    );
    await runCommand(["git", "push", "-qf", "origin", BRANCH], { cwd: seed });
    await rm(seed, { recursive: true, force: true });

    await runCommand(
      [
        "git",
        "fetch",
        "-q",
        "origin",
        `refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`,
        "--force",
      ],
      { cwd: repoDir },
    );
    await commitAs(
      repoDir,
      deployBot,
      "catalog.json",
      "this run, same identity",
    );

    await assertRemoteBranchIsOurs(await observedRemote(repoDir, BRANCH));
  });
});
