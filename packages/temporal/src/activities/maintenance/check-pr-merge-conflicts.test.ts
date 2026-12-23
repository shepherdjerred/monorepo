import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type * as SentryModule from "@sentry/bun";
import { z } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCommand } from "#activities/data-dragon/data-dragon-shell.ts";

const sentry = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@sentry/bun", async (importOriginal) => ({
  ...(await importOriginal<typeof SentryModule>()),
  captureException: sentry.captureException,
}));

beforeEach(() => {
  sentry.captureException.mockClear();
});
import {
  parseConflictPaths,
  runCheckPrMergeConflictsImpl,
} from "./check-pr-merge-conflicts.ts";
import type {
  CommitStatusState,
  ConflictCheckClient,
  ConflictCheckPullRef,
} from "./merge-conflicts/client.ts";
import { isTransientGitMergeTreeFailure } from "./check-pr-merge-conflicts-git.ts";
import type { CheckPrMergeConflictsInput } from "#shared/schemas.ts";

const OWNER = "shepherdjerred";
const REPO = "monorepo";
const MAIN_SHA = "1".repeat(40);

type StatusCall = {
  sha: string;
  state: CommitStatusState;
  description: string;
  context: string;
};

function makeClient(prs: ConflictCheckPullRef[]): {
  client: ConflictCheckClient;
  statusCalls: StatusCall[];
} {
  const statusCalls: StatusCall[] = [];
  const client: ConflictCheckClient = {
    listOpenPrs: async () => prs,
    readCommitStatus: async () => null,
    createCommitStatus: async (params) => {
      statusCalls.push({
        sha: params.sha,
        state: params.state,
        description: params.description,
        context: params.context,
      });
    },
  };
  return { client, statusCalls };
}

function pull(
  prNumber: number,
  headSha: string,
  options: { headRef?: string; baseRef?: string } = {},
): ConflictCheckPullRef {
  return {
    number: prNumber,
    head: {
      sha: headSha,
      ref: options.headRef ?? `feature/pr-${String(prNumber)}`,
    },
    base: { ref: options.baseRef ?? "main" },
  };
}

const TOKEN = {
  token: "stub-installation-token",
  expiresAt: new Date(Date.now() + 60 * 60 * 1000),
};

const STUB_WORKDIR = "/tmp/pr-merge-conflict-stub";

const noopCleanup = (): Promise<void> => Promise.resolve();

const stubPrepareWorkDir = async (): Promise<{
  workDir: string;
  cleanup: () => Promise<void>;
}> => {
  return { workDir: STUB_WORKDIR, cleanup: noopCleanup };
};

const CLEAN_STATUS = {
  state: "success",
  description: "Clean merge with main",
  target_url: null,
} as const;

const SINGLE_PR_INPUT = {
  kind: "single-pr",
  owner: OWNER,
  repo: REPO,
  prNumber: 777,
  headSha: "d".repeat(40),
  baseRef: "main",
} as const satisfies CheckPrMergeConflictsInput;

const singlePrDeps = {
  createInstallationToken: async () => TOKEN,
  prepareWorkDir: stubPrepareWorkDir,
  runMergeBase: async () => "base-sha",
  runMergeTree: async () => ({ exitCode: 0, stdout: "treeoid\n", stderr: "" }),
};

describe("parseConflictPaths", () => {
  it("extracts unique paths from stage lines", () => {
    const stdout = [
      "6bf05687e77bc1e908b3e0ae4eaa3ad495a7f0e9",
      "100644 102c5dad3f2272fbada18190636fdfe7ae870555 1\tpkg/file.txt",
      "100644 e28fe29e3f53f07d2b0aa5a9fc92dff111061111 2\tpkg/file.txt",
      "100644 346d56082e8f2551af3a9c70d74e2b090c2b7c71 3\tpkg/file.txt",
      "100644 deadbeefdeadbeefdeadbeefdeadbeefdeadbeef 1\tother.txt",
      "100644 cafef00dcafef00dcafef00dcafef00dcafef00d 2\tother.txt",
      "100644 babababababababababababababababababababa 3\tother.txt",
      "Auto-merging pkg/file.txt",
      "CONFLICT (content): Merge conflict in pkg/file.txt",
    ].join("\n");
    expect(parseConflictPaths(stdout)).toEqual(["other.txt", "pkg/file.txt"]);
  });

  it("returns empty for a clean tree (single OID line)", () => {
    expect(
      parseConflictPaths("71bbcdfea9fefb1e862d2ac1180902ba76c59d7e\n"),
    ).toEqual([]);
  });
});

describe("runCheckPrMergeConflictsImpl (all-prs)", () => {
  it("checks open child heads against the trunk while ignoring unrelated branches", async () => {
    const child = pull(202, "d".repeat(40), { baseRef: "parent" });
    const stacked = {
      ...child,
      head: { ...child.head, repo: { id: 1 } },
      base: { ...child.base, repo: { id: 1 } },
      stack: {
        number: 1,
        position: 3,
        size: 3,
        base: { ref: "main", sha: MAIN_SHA },
      },
    };
    const { client, statusCalls } = makeClient([
      stacked,
      pull(203, "e".repeat(40), { baseRef: "parent" }),
    ]);
    await runCheckPrMergeConflictsImpl(
      { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
      { ...singlePrDeps, createClient: () => client },
    );
    expect(statusCalls.map((call) => call.sha)).toEqual([child.head.sha]);
  });

  it("posts success for a clean PR and failure for a conflicting PR", async () => {
    const cleanSha = "c".repeat(40);
    const conflictSha = "f".repeat(40);
    const { client, statusCalls } = makeClient([
      pull(101, cleanSha),
      pull(202, conflictSha),
    ]);

    const conflictStdout = [
      "treeoidtreeoidtreeoidtreeoidtreeoidtreeoid",
      "100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1\tsrc/foo.ts",
      "100644 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2\tsrc/foo.ts",
      "100644 cccccccccccccccccccccccccccccccccccccccc 3\tsrc/foo.ts",
      "CONFLICT (content): Merge conflict in src/foo.ts",
    ].join("\n");

    const result = await runCheckPrMergeConflictsImpl(
      { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
      {
        createInstallationToken: async () => TOKEN,
        createClient: () => client,
        prepareWorkDir: stubPrepareWorkDir,
        runMergeBase: async () => "base-sha",
        runMergeTree: async (_dir, _base, prNumber) =>
          prNumber === 101
            ? {
                exitCode: 0,
                stdout: "treeoidcleancleancleanclean\n",
                stderr: "",
              }
            : { exitCode: 1, stdout: conflictStdout, stderr: "" },
      },
    );

    expect(result.prsChecked).toBe(2);
    expect(result.clean).toBe(1);
    expect(result.conflicts).toBe(1);
    expect(result.errored).toBe(0);

    const byShas = new Map(statusCalls.map((c) => [c.sha, c]));
    const clean = byShas.get(cleanSha);
    const conflict = byShas.get(conflictSha);
    expect(clean).toBeDefined();
    expect(conflict).toBeDefined();
    if (clean === undefined || conflict === undefined) {
      throw new Error("expected both statuses");
    }
    expect(clean.context).toBe("ci/merge-conflict");
    expect(clean.state).toBe("success");
    expect(clean.description).toContain("Clean merge");
    expect(conflict.state).toBe("failure");
    expect(conflict.description).toContain("Conflicts with main");
    expect(conflict.description).toContain("1 file(s)");
  });

  it("captures per-PR errors without aborting the whole activity", async () => {
    const okSha = "1".repeat(40);
    const badSha = "2".repeat(40);
    const { client, statusCalls } = makeClient([
      pull(301, okSha),
      pull(302, badSha),
    ]);

    const result = await runCheckPrMergeConflictsImpl(
      { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
      {
        createInstallationToken: async () => TOKEN,
        createClient: () => client,
        prepareWorkDir: stubPrepareWorkDir,
        runMergeBase: async (_dir, prNumber) => {
          if (prNumber === 302) {
            throw new Error(
              "fatal: Not a valid object name refs/pull/302/head",
            );
          }
          return "base-sha";
        },
        runMergeTree: async () => ({
          exitCode: 0,
          stdout: "treeoid\n",
          stderr: "",
        }),
      },
    );

    expect(result.prsChecked).toBe(2);
    expect(result.clean).toBe(1);
    expect(result.errored).toBe(1);
    expect(sentry.captureException).toHaveBeenCalledOnce();
    // Only the good PR got a status posted; the errored one is skipped.
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0]?.sha).toBe(okSha);
  });

  it("treats merge-tree exit codes >1 as activity errors per PR", async () => {
    const sha = "9".repeat(40);
    const { client, statusCalls } = makeClient([pull(401, sha)]);

    const result = await runCheckPrMergeConflictsImpl(
      { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
      {
        createInstallationToken: async () => TOKEN,
        createClient: () => client,
        prepareWorkDir: stubPrepareWorkDir,
        runMergeBase: async () => "base-sha",
        runMergeTree: async () => ({
          exitCode: 128,
          stdout: "",
          stderr: "fatal: bad object",
        }),
      },
    );

    expect(result.errored).toBe(1);
    expect(statusCalls).toHaveLength(0);
  });

  it("returns early when there are zero open PRs targeting main", async () => {
    const { client, statusCalls } = makeClient([]);
    const result = await runCheckPrMergeConflictsImpl(
      { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
      {
        createInstallationToken: async () => TOKEN,
        createClient: () => client,
        // prepareWorkDir intentionally omitted — must not be invoked.
      },
    );
    expect(result.prsChecked).toBe(0);
    expect(statusCalls).toHaveLength(0);
  });
});

describe("runCheckPrMergeConflictsImpl status publication", () => {
  it("posts a single status for the targeted PR", async () => {
    const { client, statusCalls } = makeClient([]);
    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => client,
    });
    expect(result.prsChecked).toBe(1);
    expect(result.clean).toBe(1);
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0]?.sha).toBe(SINGLE_PR_INPUT.headSha);
    expect(statusCalls[0]?.state).toBe("success");
  });

  it("recomputes mergeability without posting an identical status", async () => {
    const { client, statusCalls } = makeClient([]);
    const readCommitStatus = vi.fn(async () => CLEAN_STATUS);
    const runMergeTree = vi.fn(singlePrDeps.runMergeTree);
    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => ({ ...client, readCommitStatus }),
      runMergeTree,
    });

    expect(runMergeTree).toHaveBeenCalledOnce();
    expect(readCommitStatus).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        owner: OWNER,
        repo: REPO,
        sha: SINGLE_PR_INPUT.headSha,
        context: "ci/merge-conflict",
      }),
    );
    expect(result).toMatchObject({ clean: 1, conflicts: 0, errored: 0 });
    expect(statusCalls).toHaveLength(0);
  });

  it("finds the matching context on a later page of combined statuses", async () => {
    const endpoint = `https://api.github.com/repos/${OWNER}/${REPO}/commits/${SINGLE_PR_INPUT.headSha}/status`;
    const unrelated = Array.from({ length: 100 }, (_, index) => ({
      ...CLEAN_STATUS,
      context: `unrelated-${index.toString()}`,
    }));
    const fetch = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({
          url: endpoint,
          total_count: 101,
          statuses: unrelated,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          url: endpoint,
          total_count: 101,
          statuses: [{ ...CLEAN_STATUS, context: "CI/Merge-Conflict" }],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await runCheckPrMergeConflictsImpl(
        SINGLE_PR_INPUT,
        singlePrDeps,
      );
      expect(result).toMatchObject({ clean: 1, errored: 0 });
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        `${endpoint}?per_page=100&page=1`,
        `${endpoint}?per_page=100&page=2`,
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { ...CLEAN_STATUS, state: "failure" },
    { ...CLEAN_STATUS, description: "Previously documented result" },
    {
      ...CLEAN_STATUS,
      target_url: "https://github.com/shepherdjerred/monorepo",
    },
  ])("replaces the status when its payload differs (%j)", async (current) => {
    const { client, statusCalls } = makeClient([]);
    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => ({
        ...client,
        readCommitStatus: async () => current,
      }),
    });

    expect(result).toMatchObject({ clean: 1, errored: 0 });
    expect(statusCalls).toEqual([
      {
        sha: SINGLE_PR_INPUT.headSha,
        context: "ci/merge-conflict",
        state: CLEAN_STATUS.state,
        description: CLEAN_STATUS.description,
      },
    ]);
  });

  it.each([
    { code: 422, readBack: CLEAN_STATUS, reads: 2, clean: 1, errored: 0 },
    { code: 422, readBack: null, reads: 2, clean: 0, errored: 1 },
    { code: 500, readBack: CLEAN_STATUS, reads: 1, clean: 0, errored: 1 },
  ])(
    "checks a rejected status write (HTTP $code, $errored errors)",
    async (scenario) => {
      const { client } = makeClient([]);
      const readCommitStatus = vi
        .fn<ConflictCheckClient["readCommitStatus"]>()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(scenario.readBack);
      const createCommitStatus = vi.fn().mockRejectedValue(
        Object.assign(new Error("Status write failed"), {
          status: scenario.code,
        }),
      );
      const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
        ...singlePrDeps,
        createClient: () => ({
          ...client,
          readCommitStatus,
          createCommitStatus,
        }),
      });

      expect(createCommitStatus).toHaveBeenCalledOnce();
      expect(readCommitStatus).toHaveBeenCalledTimes(scenario.reads);
      expect(result).toMatchObject({
        clean: scenario.clean,
        errored: scenario.errored,
      });
    },
  );
});

describe("runCheckPrMergeConflictsImpl single-PR ref guards", () => {
  it("does not publish against the old SHA after the fetched PR head moves", async () => {
    const workDir = await mkdtemp(
      path.join(tmpdir(), "merge-conflict-fixture-"),
    );
    try {
      await runCommand(["git", "init", "-q", "-b", "main"], { cwd: workDir });
      await runCommand(
        [
          "git",
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "--allow-empty",
          "-m",
          "fetched head",
        ],
        { cwd: workDir },
      );
      await runCommand(
        [
          "git",
          "update-ref",
          `refs/pull/${SINGLE_PR_INPUT.prNumber.toString()}/head`,
          "HEAD",
        ],
        { cwd: workDir },
      );
      const { client, statusCalls } = makeClient([]);
      const readCommitStatus = vi.fn(async () => null);
      const createCommitStatus = vi.fn<
        ConflictCheckClient["createCommitStatus"]
      >(client.createCommitStatus);
      const runMergeTree = vi.fn(singlePrDeps.runMergeTree);
      const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
        createInstallationToken: singlePrDeps.createInstallationToken,
        createClient: () => ({
          ...client,
          readCommitStatus,
          createCommitStatus,
        }),
        prepareWorkDir: async () => ({ workDir, cleanup: noopCleanup }),
        runMergeTree,
      });

      expect(result).toMatchObject({
        clean: 0,
        conflicts: 0,
        errored: 0,
        skipped: 1,
      });
      expect(sentry.captureException).not.toHaveBeenCalled();
      expect(runMergeTree).not.toHaveBeenCalled();
      expect(readCommitStatus).not.toHaveBeenCalled();
      expect(createCommitStatus).not.toHaveBeenCalled();
      expect(statusCalls).toHaveLength(0);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it("skips PRs targeting a non-main base", async () => {
    const input: CheckPrMergeConflictsInput = {
      kind: "single-pr",
      owner: OWNER,
      repo: REPO,
      prNumber: 999,
      headSha: "e".repeat(40),
      baseRef: "gh-pages",
    };
    const { client, statusCalls } = makeClient([]);
    let prepareCalled = false;
    const result = await runCheckPrMergeConflictsImpl(input, {
      createInstallationToken: async () => TOKEN,
      createClient: () => client,
      prepareWorkDir: async () => {
        prepareCalled = true;
        return stubPrepareWorkDir();
      },
    });
    expect(result.prsChecked).toBe(0);
    expect(statusCalls).toHaveLength(0);
    // We did mint a token (the early-return is inside the kind branch) but the
    // work directory was never prepared — git ops are skipped entirely.
    expect(prepareCalled).toBe(false);
  });
});

describe("runCheckPrMergeConflictsImpl transient git merge-tree retries", () => {
  const PROMISOR_DNS_STDERR =
    "fatal: unable to access 'https://github.com/shepherdjerred/monorepo.git/': Could not resolve host: github.com\nfatal: could not fetch 1234567890abcdef from promisor remote\n";

  it("classifies transient exit-128 transport errors and rejects non-transient failures", () => {
    expect(isTransientGitMergeTreeFailure(128, PROMISOR_DNS_STDERR)).toBe(true);
    expect(
      isTransientGitMergeTreeFailure(
        128,
        "error: RPC failed; HTTP 502 curl 22 The requested URL returned error: 502",
      ),
    ).toBe(true);
    expect(isTransientGitMergeTreeFailure(128, "fatal: bad object")).toBe(
      false,
    );
    expect(isTransientGitMergeTreeFailure(1, PROMISOR_DNS_STDERR)).toBe(false);
  });

  it("recovers on retry from a transient exit-128 promisor DNS failure without capturing to Sentry", async () => {
    const { client, statusCalls } = makeClient([]);
    const sleepCalls: number[] = [];
    const seenEnvs: (Record<string, string> | undefined)[] = [];
    const gitEnv = {
      GH_TOKEN: TOKEN.token,
      GIT_ASKPASS: "/tmp/askpass.sh",
      GIT_TERMINAL_PROMPT: "0",
    };
    const runMergeTree = vi
      .fn<
        (
          workDir: string,
          mergeBase: string,
          prNumber: number,
          env?: Record<string, string>,
        ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
      >()
      .mockImplementationOnce(async (_dir, _base, _pr, env) => {
        seenEnvs.push(env);
        return { exitCode: 128, stdout: "", stderr: PROMISOR_DNS_STDERR };
      })
      .mockImplementationOnce(async (_dir, _base, _pr, env) => {
        seenEnvs.push(env);
        return { exitCode: 0, stdout: "treeoid\n", stderr: "" };
      });

    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => client,
      prepareWorkDir: async () => ({
        workDir: STUB_WORKDIR,
        gitEnv,
        cleanup: noopCleanup,
      }),
      runMergeTree,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(runMergeTree).toHaveBeenCalledTimes(2);
    expect(sleepCalls).toEqual([1000]);
    expect(seenEnvs).toEqual([gitEnv, gitEnv]);
    expect(result).toMatchObject({ clean: 1, conflicts: 0, errored: 0 });
    expect(sentry.captureException).not.toHaveBeenCalled();
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0]?.state).toBe("success");
  });

  it("exhausts retries on persistent transient exit-128 failures and captures to Sentry", async () => {
    const { client, statusCalls } = makeClient([]);
    const sleepCalls: number[] = [];
    const runMergeTree = vi.fn(async () => ({
      exitCode: 128,
      stdout: "",
      stderr: PROMISOR_DNS_STDERR,
    }));

    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => client,
      runMergeTree,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    expect(runMergeTree).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([1000, 3000]);
    expect(result).toMatchObject({ clean: 0, conflicts: 0, errored: 1 });
    expect(sentry.captureException).toHaveBeenCalledOnce();
    expect(statusCalls).toHaveLength(0);
  });

  it("fails immediately on attempt 1 for a non-transient exit-128 error without retrying", async () => {
    const { client, statusCalls } = makeClient([]);
    const sleep = vi.fn(noopCleanup);
    const runMergeTree = vi.fn(async () => ({
      exitCode: 128,
      stdout: "",
      stderr: "fatal: bad object deadbeef",
    }));

    const result = await runCheckPrMergeConflictsImpl(SINGLE_PR_INPUT, {
      ...singlePrDeps,
      createClient: () => client,
      runMergeTree,
      sleep,
    });

    expect(runMergeTree).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ clean: 0, conflicts: 0, errored: 1 });
    expect(sentry.captureException).toHaveBeenCalledOnce();
    expect(statusCalls).toHaveLength(0);
  });

  it("retries PR lookup briefly when a stacked child PR registers pull.stack after pushing (AI-2013)", async () => {
    const { client, statusCalls } = makeClient([]);
    const sleepCalls: number[] = [];
    let getPrCalls = 0;
    const basePr = {
      number: 42,
      head: {
        sha: SINGLE_PR_INPUT.headSha,
        ref: "child-branch",
        repo: { id: 1 },
      },
      base: { ref: "parent-branch", repo: { id: 1 } },
    };
    const result = await runCheckPrMergeConflictsImpl(
      { ...SINGLE_PR_INPUT, baseRef: "parent-branch" },
      {
        ...singlePrDeps,
        createClient: () => ({
          ...client,
          getPr: async () => {
            getPrCalls += 1;
            return getPrCalls === 1
              ? basePr
              : {
                  ...basePr,
                  stack: {
                    number: 7,
                    position: 2,
                    size: 2,
                    base: { ref: "main", sha: "a".repeat(40) },
                  },
                };
          },
        }),
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      },
    );

    expect(getPrCalls).toBe(2);
    expect(sleepCalls).toEqual([1500, 2500]);
    expect(result).toMatchObject({ clean: 1, conflicts: 0, errored: 0 });
    expect(statusCalls[0]?.state).toBe("success");
  });
});

const CONFLICT_STDOUT = [
  "treeoidtreeoidtreeoidtreeoidtreeoidtreeoid",
  "100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1\tpackages/media/src/app.ts",
  "CONFLICT (content): Merge conflict in packages/media/src/app.ts",
].join("\n");

const RecordedWakeupBodySchema = z.record(z.string(), z.unknown());

function mockAgentsWakeupFetch(recorded: Record<string, unknown>[]) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.pathname === "/trpc/agents.resolveTarget") {
      return Response.json({
        result: {
          data: {
            parsed: {
              kind: "pr",
              refId: `${OWNER}/${REPO}#6749`,
              repo: `${OWNER}/${REPO}`,
              prNumber: 6749,
            },
            agents: [],
            primaryAgent: {
              id: "11111111-1111-4111-8111-111111111111",
              key: "codex:owner-6749",
              kind: "agent",
              name: "Owner 6749",
              parentKey: null,
              launchId: null,
              hostname: "karpathy",
              machineId: "karpathy",
              platform: "darwin",
              harness: "codex",
              harnessVersion: null,
              executable: null,
              model: null,
              effort: null,
              sessionId: null,
              sessionFile: null,
              sessionLink: null,
              brimSessionId: null,
              costProvenance: null,
              herdrCoreId: "karpathy",
              hcTerminal: "t9",
              hcAddress: "karpathy/t9",
              herdrSpace: null,
              herdrSpaceName: null,
              herdrTab: null,
              herdrTabName: null,
              herdrPane: null,
              status: "idle",
              terminalState: "idle",
              startedAt: "2026-12-22T18:00:00.000Z",
              lastHeartbeatAt: "2026-12-22T19:00:00.000Z",
              lastActivityAt: "2026-12-22T19:00:00.000Z",
              endedAt: null,
              exitReason: null,
              seenCount: 1,
              firstMetadata: {},
              metadata: {},
              createdAt: "2026-12-22T18:00:00.000Z",
              updatedAt: "2026-12-22T19:00:00.000Z",
            },
            matchedVia: "link:pr",
          },
        },
      });
    }
    if (url.pathname === "/trpc/wakeups.enqueue") {
      const body = RecordedWakeupBodySchema.parse(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      );
      recorded.push(body);
      return Response.json({
        result: {
          data: {
            wakeup: null,
            created: true,
            deduplicated: false,
            suppressed: false,
            reason: null,
          },
        },
      });
    }
    return Response.json({ error: "unexpected" }, { status: 404 });
  };
}

async function runConflictWakeupScenario(options: {
  readonly headSha: string;
  readonly previousClean: boolean;
  readonly ownerWakeupEnabled?: boolean;
}) {
  const { client, statusCalls } = makeClient([pull(6749, options.headSha)]);
  const recorded: Record<string, unknown>[] = [];
  const result = await runCheckPrMergeConflictsImpl(
    { kind: "all-prs", owner: OWNER, repo: REPO, mainSha: MAIN_SHA },
    {
      ...singlePrDeps,
      createClient: () =>
        options.previousClean
          ? { ...client, readCommitStatus: async () => CLEAN_STATUS }
          : client,
      runMergeTree: async () => ({
        exitCode: 1,
        stdout: CONFLICT_STDOUT,
        stderr: "",
      }),
      agentsTarget: {
        baseUrl: "https://agents.example.test",
        token: "tok",
        fetch: mockAgentsWakeupFetch(recorded),
        signal: undefined,
      },
      ...(options.ownerWakeupEnabled === undefined
        ? {}
        : { ownerWakeupEnabled: options.ownerWakeupEnabled }),
    },
  );
  return { result, statusCalls, recorded };
}

describe("runCheckPrMergeConflictsImpl owner wakeup emission", () => {
  it("enqueues pr-merge-conflict wakeup when ci/merge-conflict transitions success -> failure after main advances", async () => {
    const headSha = "f".repeat(40);
    const { result, statusCalls, recorded } = await runConflictWakeupScenario({
      headSha,
      previousClean: true,
    });
    expect(result.conflicts).toBe(1);
    expect(statusCalls[0]?.state).toBe("failure");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      agentKey: "codex:owner-6749",
      prNumber: 6749,
      eventKind: "pr-merge-conflict",
      headSha,
      baseSha: MAIN_SHA,
    });
  });

  it("does not enqueue wakeup when previous status was not success or when ownerWakeupEnabled is false", async () => {
    const headSha = "e".repeat(40);
    const notPreviouslyClean = await runConflictWakeupScenario({
      headSha,
      previousClean: false,
    });
    expect(notPreviouslyClean.recorded).toHaveLength(0);

    const disabled = await runConflictWakeupScenario({
      headSha,
      previousClean: true,
      ownerWakeupEnabled: false,
    });
    expect(disabled.recorded).toHaveLength(0);
  });
});
