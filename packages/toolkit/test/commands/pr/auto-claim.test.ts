import { afterEach, describe, expect, test, vi } from "vitest";
import { landPr } from "#commands/pr/land.ts";
import { ciCommand, type waitForPr } from "#commands/ci.ts";
import { CiObserver } from "#lib/ci/observer.ts";
import { GitHubClient } from "#lib/ci/github.ts";
import { registerSubmittedPrLinks } from "#lib/git-spice/agents-link.ts";
import { makeMockRegisterOutput } from "#test/lib/agent/mock-registry.ts";

describe("PR ownership auto-claim hooks", () => {
  test("landPr invokes claimPr hook for the target PR number", async () => {
    const claimed: number[] = [];
    const observer = new CiObserver(
      new GitHubClient("tok", "shepherdjerred/monorepo"),
      {
        baseUrl: "https://wp.example",
        token: "wp",
        repoId: 1,
      },
    );

    const wait = vi.fn<typeof waitForPr>(async () => ({
      snapshot: null,
      verdict: { outcome: "pr_closed", reasons: ["closed"], commands: [] },
      elapsedMs: 1,
    }));

    const outcome = await landPr(
      { number: 6749, observer, signal: new AbortController().signal },
      { json: false, allowRedMain: false },
      {
        claimPr: async (prNumber) => {
          claimed.push(prNumber);
        },
        wait,
        merge: vi.fn(),
      },
    );

    expect(outcome.result.verdict.outcome).toBe("pr_closed");
    expect(claimed).toEqual([6749]);
  });

  test("git-spice registerSubmittedPrLinks emits status=claimed with Herdr metadata and warns on stderr if offline", async () => {
    const emitted: unknown[] = [];
    const warnings: string[] = [];

    const baseInput = {
      env: {
        CODEX_THREAD_ID: "thread-gs-1",
        HC_TERMINAL_ID: "t5d",
        HC_ADDRESS: "karpathy/t5d",
        HERDR_SPACE_NAME: "monorepo",
        AGENT_LAUNCH_ID: "launch-gs-1",
      },
      cwd: "/repo",
      remote: "origin",
      trunk: "main",
      targets: ["feat/ownership"],
      anchorBranch: "feat/ownership",
      anchorSha: "a".repeat(40),
      title: "feat: ownership",
      wantsReady: false,
      postMap: new Map([
        [
          "feat/ownership",
          {
            name: "feat/ownership",
            baseName: "main",
            prNumber: 6749,
            mergedPrs: [],
          },
        ],
      ]),
      api: null,
      runGit: async (args: readonly string[]) => {
        if (args[0] === "remote") {
          return {
            exitCode: 0,
            stdout: "git@github.com:shepherdjerred/monorepo.git\n",
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: `${"a".repeat(40)}\n`, stderr: "" };
      },
      isMockedSpawn: false,
      stderr: (line: string) => {
        warnings.push(line);
      },
    };

    await registerSubmittedPrLinks({
      ...baseInput,
      agentsClient: {
        register: async (input) => {
          emitted.push(input);
          return makeMockRegisterOutput(input, {}, 1);
        },
      },
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      agent: {
        key: "codex:thread-gs-1",
        metadata: {
          hcTerminal: "t5d",
          hcAddress: "karpathy/t5d",
          herdrSpaceName: "monorepo",
          launchId: "launch-gs-1",
        },
      },
      links: [
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#6749",
          role: "creator",
          status: "claimed",
        },
      ],
    });
    expect(warnings).toEqual([]);

    // Offline agents must log concise warning to stderr, not silently swallow.
    await registerSubmittedPrLinks({
      ...baseInput,
      agentsClient: {
        register: () => Promise.reject(new Error("offline")),
      },
    });
    expect(warnings).toEqual([
      "toolkit: warning: failed to record PR ownership link: offline",
    ]);
  });
});

describe("ci wait auto-claim boundary", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  test("ci wait <PR> invokes claimPr while ci wait --main does not", async () => {
    vi.stubEnv("WOODPECKER_TOKEN", "wp-tok");
    vi.stubEnv("WOODPECKER_URL", "https://wp.example");
    vi.stubEnv("WOODPECKER_REPO_ID", "1");
    vi.stubEnv("GH_TOKEN", "gh-tok");
    vi.spyOn(console, "log").mockImplementation(vi.fn());
    vi.spyOn(console, "error").mockImplementation(vi.fn());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("server down", { status: 500 })),
    );

    const claimed: { pr: number; repo: string }[] = [];
    const claimPr = async (pr: number, repo: string) => {
      claimed.push({ pr, repo });
    };

    await ciCommand("wait", "6749", {
      json: true,
      until: "first-failure",
      main: false,
      timeoutMs: 1,
      claimPr,
    });
    expect(claimed).toEqual([{ pr: 6749, repo: "shepherdjerred/monorepo" }]);

    await ciCommand("wait", undefined, {
      json: true,
      until: "first-failure",
      main: true,
      timeoutMs: 1,
      claimPr,
    });
    expect(claimed).toHaveLength(1);
  });
});
