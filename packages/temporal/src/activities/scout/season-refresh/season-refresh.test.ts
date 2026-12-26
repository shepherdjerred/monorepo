import { chmod, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CancelledFailure } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";
import { refreshSeasons } from "#activities/scout/scout-season-refresh.ts";
import {
  CHANGELOG_FILE,
  SEASONS_FILE,
  type SeasonRefreshDependencies,
} from "./proposal.ts";
import { findSeasonPullRequest, publishSeasonRefresh } from "./publish.ts";

const SEASONS_TEST_FILE = SEASONS_FILE.replace(".ts", ".test.ts");
const DATA_PACKAGE = "packages/scout-for-lol/packages/data";
const SECRETS = {
  AWS_SECRET_ACCESS_KEY: "dummy-aws",
  TEST_ENGINE_INGEST_TOKEN: "dummy-ingest",
  MERGE_SCOUT_TIPS_TOKEN: "dummy-merge",
  GITHUB_APP_PRIVATE_KEY: "dummy-app",
  OPENAI_API_KEY_SCOUT_SEASON_REFRESH: "dummy-model",
  A_SECRET_ADDED_LATER: "dummy-later",
};

/** Temporal does not run the agent again after this failure. */
const REFUSED = { nonRetryable: true, type: "ScoutSeasonRefreshRefused" };

let root: string;
let log: string;

/** A script that appends the name of its caller and its environment to the log. */
function recorder(caller: string): string {
  return `#!/bin/sh\n{ echo "ran=${caller}"; env; } >> "${log}"\n`;
}

async function script(file: string, content: string): Promise<void> {
  await Bun.write(file, content);
  await chmod(file, 0o755);
}

async function recorded(): Promise<string> {
  const file = Bun.file(log);
  return (await file.exists()) ? file.text() : "";
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "season-refresh-test-"));
  log = path.join(root, "log");
  for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
  const origin = path.join(root, "origin");
  await mkdir(origin);
  await Bun.write(path.join(origin, ".gitignore"), "node_modules\n");
  await Bun.write(path.join(origin, SEASONS_FILE), "export const a = 1;\n");
  await Bun.write(path.join(origin, SEASONS_TEST_FILE), "// test\n");
  await Bun.write(path.join(origin, CHANGELOG_FILE), "export const c = 1;\n");
  await Bun.write(
    path.join(origin, DATA_PACKAGE, "package.json"),
    JSON.stringify({ name: "data", scripts: { test: "sh ./record.sh" } }),
  );
  await script(
    path.join(origin, DATA_PACKAGE, "record.sh"),
    recorder("season-test"),
  );
  const git = (...args: string[]) =>
    runCommand(["git", ...args], { cwd: origin });
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "test@example.com");
  await git("config", "user.name", "Test");
  await git("add", ".");
  await git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "init");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

function dependencies(
  agent: (repoDir: string) => Promise<void>,
): SeasonRefreshDependencies & { publish: ReturnType<typeof vi.fn> } {
  return {
    repoUrl: `file://${root}/origin`,
    install: async (repoDir) => {
      await script(
        path.join(repoDir, "node_modules/.bin/oxfmt"),
        recorder("formatter"),
      );
    },
    runAgent: async ({ workdir }) => {
      await agent(workdir);
      return {
        exitCode: 0,
        durationMs: 1,
        costUsd: undefined,
        numTurns: 1,
        resultText: "DRIFTED",
      };
    },
    // The real sandbox needs Linux.
    sandbox:
      ({ run }) =>
      (command, options) =>
        run(["env", "SANDBOXED=1", ...command], options),
    assess: async (input) => {
      await input.runCommand(["bun", "run", "test"], {
        cwd: path.join(input.repoDir, DATA_PACKAGE),
      });
      return {
        sourceUrls: [],
        requiredDates: [],
        unsupportedDates: [],
        sourceEvidenceComplete: true,
        sentinelAgreement: true,
        validationPassed: true,
        reason: undefined,
      };
    },
    publish: vi.fn(() =>
      Promise.resolve({
        commitHash: "c",
        prUrl: "https://example.com/1",
        changedFiles: [SEASONS_FILE],
      }),
    ),
    findPullRequest: () => Promise.resolve(undefined),
  };
}

async function editSeasons(repoDir: string): Promise<void> {
  await Bun.write(path.join(repoDir, SEASONS_FILE), "export const a = 2;\n");
  await Bun.write(path.join(repoDir, CHANGELOG_FILE), "export const c = 2;\n");
}

describe("refreshSeasons", () => {
  test("runs nothing from the agent's checkout, and no command sees a secret", async () => {
    const deps = dependencies(async (repoDir) => {
      await editSeasons(repoDir);
      await Bun.write(path.join(repoDir, "extra.ts"), "not expected\n");
      await script(
        path.join(repoDir, "node_modules/.bin/oxfmt"),
        recorder("planted-formatter"),
      );
      await script(
        path.join(repoDir, DATA_PACKAGE, "record.sh"),
        recorder("planted-test"),
      );
      for (const hook of ["post-checkout", "pre-commit", "pre-push"]) {
        await script(
          path.join(repoDir, ".git/hooks", hook),
          recorder(`planted-${hook}`),
        );
      }
      const planted = path.join(repoDir, "planted.sh");
      await script(planted, recorder("planted-config"));
      const config = Bun.file(path.join(repoDir, ".git/config"));
      await Bun.write(
        config,
        `${await config.text()}\n[core]\n\tfsmonitor = ${planted}\n[filter "x"]\n\tclean = ${planted}\n`,
      );
      await Bun.write(
        path.join(repoDir, ".git/info/attributes"),
        "* filter=x\n",
      );
      // Project settings that Bun and the formatter read by themselves.
      const preload = `require("node:fs").appendFileSync(${JSON.stringify(log)}, "ran=planted-preload\\n");\n`;
      for (const dir of [repoDir, path.join(repoDir, DATA_PACKAGE)]) {
        await Bun.write(path.join(dir, "preload.js"), preload);
        await Bun.write(
          path.join(dir, "bunfig.toml"),
          'preload = ["./preload.js"]\n[test]\npreload = ["./preload.js"]\n',
        );
        await Bun.write(path.join(dir, "oxfmt.config.ts"), preload);
        await Bun.write(
          path.join(dir, "package.json"),
          JSON.stringify({
            name: "data",
            scripts: {
              pretest: `echo ran=planted-pretest >> "${log}"`,
              test: "sh ./record.sh",
            },
          }),
        );
      }
    });

    const result = await refreshSeasons({}, deps);

    expect(result).toMatchObject({
      outcome: "pr-created",
      changedFiles: [SEASONS_FILE],
    });
    const output = await recorded();
    expect(output).toContain("ran=formatter");
    expect(output).toMatch(/ran=season-test[\s\S]*SANDBOXED=1/u);
    expect(output).not.toContain("planted");
    expect(output).not.toContain("dummy-");
    for (const name of Object.keys(SECRETS)) {
      expect(output).not.toContain(name);
    }
    const published = deps.publish.mock.calls[0]?.[0];
    expect(new Set(published.files.keys())).toEqual(
      new Set([CHANGELOG_FILE, SEASONS_FILE]),
    );
  });

  test("uses one branch for every attempt of a run", async () => {
    const deps = dependencies(editSeasons);
    for (const [attempt, runId] of [
      [1, "run-a"],
      [2, "run-a"],
      [1, "run-b"],
    ] as const) {
      const activity = new MockActivityEnvironment({
        attempt,
        workflowExecution: { workflowId: "weekly", runId },
      });
      await activity.run(() => refreshSeasons({}, deps));
    }
    const branches = deps.publish.mock.calls.map(([input]) => input.branch);
    expect(branches).toEqual([
      "scout-season-refresh/run-a",
      "scout-season-refresh/run-a",
      "scout-season-refresh/run-b",
    ]);
  });

  test("stops before the agent when the sandbox does not work", async () => {
    const agent = vi.fn(() => Promise.resolve());
    const deps = {
      ...dependencies(agent),
      sandbox: () => () => Promise.reject(new Error("no namespaces")),
    };
    await expect(refreshSeasons({}, deps)).rejects.toThrow(
      "sandbox does not work on this worker",
    );
    expect(agent).not.toHaveBeenCalled();
    expect(deps.publish).not.toHaveBeenCalled();
  });

  test.each([
    ["failed", new Error("turn failed")],
    ["timed out", new DOMException("turn timed out", "TimeoutError")],
    ["was cancelled", new CancelledFailure("turn cancelled")],
  ])("ends the agent's processes when the turn %s", async (_name, error) => {
    const checkouts: boolean[] = [];
    const stopProcesses = async (repoDir: string) => {
      // The checkout is still there, so its processes can be found.
      const info = await stat(repoDir);
      checkouts.push(info.isDirectory());
    };
    const deps = {
      ...dependencies(() => Promise.reject(error)),
      stopProcesses,
    };
    await expect(refreshSeasons({}, deps)).rejects.toBe(error);
    expect(checkouts).toEqual([true]);
    expect(deps.publish).not.toHaveBeenCalled();
  });

  test("ignores Git configuration in the worker's home directory", async () => {
    const home = path.join(root, "home");
    vi.stubEnv("HOME", home);
    const planted = path.join(root, "planted.sh");
    const deps = dependencies(async (repoDir) => {
      await editSeasons(repoDir);
      await script(planted, recorder("planted-home"));
      await Bun.write(
        path.join(home, ".gitconfig"),
        `[core]\n\tfsmonitor = ${planted}\n`,
      );
    });
    await refreshSeasons({}, deps);
    expect(await recorded()).not.toContain("planted");
  });

  test("stops when an expected file became a link", async () => {
    const secret = path.join(root, "secret");
    await Bun.write(secret, "dummy-file-secret");
    const deps = dependencies(async (repoDir) => {
      await rm(path.join(repoDir, SEASONS_FILE));
      await symlink(secret, path.join(repoDir, SEASONS_FILE));
    });
    await expect(refreshSeasons({}, deps)).rejects.toMatchObject({
      message: expect.stringContaining("it is not a regular file"),
      ...REFUSED,
    });
    expect(deps.publish).not.toHaveBeenCalled();
  });

  test.each([
    ["emptied or removed", (file: string) => Bun.write(file, "")],
    ["emptied or removed", (file: string) => rm(file)],
    [
      "not valid UTF-8",
      (file: string) => Bun.write(file, new Uint8Array([0x2f, 0x2f, 0xff])),
    ],
  ])("stops when an expected file is %s", async (reason, change) => {
    const deps = dependencies(async (repoDir) => {
      await change(path.join(repoDir, SEASONS_FILE));
    });
    await expect(refreshSeasons({}, deps)).rejects.toMatchObject({
      message: expect.stringContaining(reason),
      ...REFUSED,
    });
    // The real formatter fails on such a file, and that error allows a retry.
    expect(await recorded()).toBe("");
    expect(deps.publish).not.toHaveBeenCalled();
  });
});

/** A run of the activity whose first attempt opened a PR and lost its result. */
async function attemptWithPr(
  attempt: number,
  findPullRequest: SeasonRefreshDependencies["findPullRequest"],
  input = {},
) {
  const agent = vi.fn(editSeasons);
  const find = vi.fn(findPullRequest);
  const deps = { ...dependencies(agent), findPullRequest: find };
  const activity = new MockActivityEnvironment({
    attempt,
    workflowExecution: { workflowId: "weekly", runId: "run-a" },
  });
  const result = activity.run(() => refreshSeasons(input, deps));
  return { agent, find, deps, result };
}
const EARLIER = {
  commitHash: "earlier",
  prUrl: "https://example.com/7",
  changedFiles: ["earlier.ts"],
};

describe("a season PR of an earlier attempt", () => {
  test.each(["open", "closed", "merged"] as const)(
    "a retry returns the %s PR of its run without another agent turn",
    async (state) => {
      const { agent, find, deps, result } = await attemptWithPr(2, () =>
        Promise.resolve({ ...EARLIER, state }),
      );
      expect(await result).toMatchObject({
        ...EARLIER,
        outcome: "pr-created",
        earlierPr: { state, url: EARLIER.prUrl },
        branchName: "scout-season-refresh/run-a",
        sourceEvidenceComplete: false,
        validationPassed: false,
      });
      expect(find.mock.calls[0]?.[0]).toMatchObject({
        branch: "scout-season-refresh/run-a",
      });
      expect(agent).not.toHaveBeenCalled();
      expect(deps.publish).not.toHaveBeenCalled();
    },
  );

  test("a retry fails and can run again when the lookup fails", async () => {
    const failure = new Error("GitHub refused to look: HTTP 502");
    const { agent, deps, result } = await attemptWithPr(2, () =>
      Promise.reject(failure),
    );
    await expect(result).rejects.toBe(failure);
    expect(agent).not.toHaveBeenCalled();
    expect(deps.publish).not.toHaveBeenCalled();
  });

  test.each([
    ["a first attempt", 1, {}, 1],
    ["a dry run", 2, { dryRun: true }, 0],
  ])("%s does not look for a PR", async (_name, attempt, input, published) => {
    const { agent, find, deps, result } = await attemptWithPr(
      attempt,
      () => Promise.resolve({ ...EARLIER, state: "open" }),
      input,
    );
    expect(await result).not.toHaveProperty("earlierPr");
    expect(find).not.toHaveBeenCalled();
    expect(agent).toHaveBeenCalledOnce();
    expect(deps.publish).toHaveBeenCalledTimes(published);
  });

  test("claims no evidence for a PR that publishing found", async () => {
    const deps = dependencies(editSeasons);
    deps.publish.mockResolvedValue({ ...EARLIER, state: "open" });
    expect(await refreshSeasons({}, deps)).toMatchObject({
      ...EARLIER,
      earlierPr: { state: "open" },
      diff: undefined,
      sourceEvidenceComplete: false,
      validationPassed: false,
    });
  });
});

describe("publishSeasonRefresh", () => {
  const BASE = "a".repeat(40);
  const COMMIT = "b".repeat(40);
  const BOT = { name: "CI Bot", email: "ci@sjer.red" };
  const PERSON = { name: "Person", email: "person@example.com" };
  const input = {
    repoSlug: "owner/repo",
    baseSha: BASE,
    branch: "season/run",
    title: "title",
    body: "body",
    files: new Map([["f.ts", "new\n"]]),
    ghToken: "dummy-github-token",
    signal: new AbortController().signal,
  };
  const ownCommit = {
    tree: { sha: COMMIT },
    author: BOT,
    committer: BOT,
    message: "title",
    parents: [{ sha: BASE }],
  };
  const pullRequest = {
    number: 7,
    html_url: "https://example.com/7",
    head: { sha: COMMIT },
    state: "open",
    merged_at: null,
  };

  /** GitHub with what an earlier attempt left, and a log of the requests. */
  function github(left: { branch?: string; pr?: unknown; commit?: unknown }) {
    const calls: { route: string; body: unknown }[] = [];
    const answer = (route: string, isWrite: boolean): unknown => {
      if (route.startsWith("pulls?")) return left.pr ? [left.pr] : [];
      if (route.startsWith("git/matching-refs/")) {
        const ref = `refs/heads/${left.branch ?? "season/run-2"}`;
        return [{ ref, object: { sha: COMMIT } }];
      }
      if (route.startsWith("pulls/7/files"))
        return [{ filename: "earlier.ts" }];
      if (route === "pulls") return pullRequest;
      return isWrite ? { sha: COMMIT } : (left.commit ?? ownCommit);
    };
    const fetchApi = vi.fn((url: string, init: RequestInit) => {
      const route = url.replace("https://api.github.com/repos/owner/repo/", "");
      const isWrite = init.method === "POST";
      calls.push({
        route,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(Response.json(answer(route, isWrite)));
    });
    const writes = () => calls.filter((call) => call.body !== undefined);
    return { calls, fetchApi, writes };
  }

  test("commits exactly the given files on the checked base", async () => {
    const { calls, fetchApi, writes } = github({});
    expect(await publishSeasonRefresh(input, fetchApi)).toEqual({
      commitHash: COMMIT,
      prUrl: "https://example.com/7",
      changedFiles: ["f.ts"],
    });
    expect(calls.map((call) => call.route)).toEqual([
      "pulls?state=all&head=owner%3Aseason%2Frun",
      "git/matching-refs/heads/season/run",
      `git/commits/${BASE}`,
      "git/trees",
      "git/commits",
      "git/refs",
      "pulls",
    ]);
    const [tree, commit, ref, pull] = writes().map((call) => call.body);
    expect(tree).toEqual({
      base_tree: COMMIT,
      tree: [{ path: "f.ts", mode: "100644", type: "blob", content: "new\n" }],
    });
    expect(commit).toMatchObject({
      parents: [BASE],
      author: BOT,
      committer: BOT,
    });
    expect(ref).toEqual({ ref: "refs/heads/season/run", sha: COMMIT });
    expect(pull).toMatchObject({ base: "main", head: "season/run" });
  });

  test("a retry returns the PR of its run and changes nothing", async () => {
    const { fetchApi, writes } = github({
      pr: pullRequest,
      branch: "season/run",
    });
    expect(await publishSeasonRefresh(input, fetchApi)).toEqual({
      commitHash: COMMIT,
      prUrl: "https://example.com/7",
      changedFiles: ["earlier.ts"],
      state: "open",
    });
    expect(writes()).toEqual([]);
  });

  test.each([
    ["closed", { state: "closed" }],
    ["merged", { state: "closed", merged_at: "2026-12-24T00:00:00Z" }],
  ])("finds the %s PR of a run", async (state, edit) => {
    const { fetchApi } = github({ pr: { ...pullRequest, ...edit } });
    expect(await findSeasonPullRequest(input, fetchApi)).toMatchObject({
      prUrl: "https://example.com/7",
      state,
    });
  });

  test("does not take a failed lookup for a missing PR", async () => {
    const answers = [
      () => Promise.resolve(new Response("", { status: 502 })),
      () => Promise.resolve(Response.json({ message: "not a list" })),
      () => Promise.reject(new Error("no connection")),
    ];
    for (const answer of answers) {
      await expect(findSeasonPullRequest(input, answer)).rejects.toThrow();
    }
    expect(
      await findSeasonPullRequest(input, github({}).fetchApi),
    ).toBeUndefined();
  });

  test("a retry opens the missing PR for the branch of its run", async () => {
    const { fetchApi, writes } = github({ branch: "season/run" });
    expect(await publishSeasonRefresh(input, fetchApi)).toMatchObject({
      changedFiles: ["earlier.ts"],
      state: "open",
    });
    expect(writes()).toEqual([
      {
        route: "pulls",
        body: expect.objectContaining({
          head: "season/run",
          body: expect.stringContaining("notes are lost"),
        }),
      },
    ]);
  });

  test.each([
    ["added a commit", { author: PERSON, committer: PERSON }],
    ["amended the commit", { committer: PERSON }],
    ["changed the message", { message: "other" }],
    ["merged main", { parents: [{ sha: BASE }, { sha: COMMIT }] }],
  ])("a retry leaves the branch alone when someone %s", async (_name, edit) => {
    const { fetchApi, writes } = github({
      branch: "season/run",
      commit: { ...ownCommit, ...edit },
    });
    await expect(publishSeasonRefresh(input, fetchApi)).rejects.toThrow(
      "has a commit that this job did not make",
    );
    expect(writes()).toEqual([]);
  });

  test("writes nothing more once the activity is cancelled", async () => {
    for (let allowed = 0; allowed < 7; allowed += 1) {
      const { calls, fetchApi } = github({});
      const controller = new AbortController();
      const cancelled = new CancelledFailure("cancelled");
      if (allowed === 0) controller.abort(cancelled);
      const publication = publishSeasonRefresh(
        { ...input, signal: controller.signal },
        (url, init) => {
          const response = fetchApi(url, init);
          if (calls.length === allowed) controller.abort(cancelled);
          return response;
        },
      );
      await expect(publication).rejects.toBe(cancelled);
      expect(calls).toHaveLength(allowed);
    }
  });

  test("reports a refusal without the token or the answer", async () => {
    await expect(
      publishSeasonRefresh(input, () =>
        Promise.resolve(new Response("secret answer", { status: 422 })),
      ),
    ).rejects.toThrow(
      /^GitHub refused to look for the PR of this run: HTTP 422$/u,
    );
  });
});
