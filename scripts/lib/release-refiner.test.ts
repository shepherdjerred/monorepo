import { afterEach, describe, expect, test, vi } from "vitest";
import { Thread } from "@openai/codex-sdk";

import {
  gatewayCodexConfig,
  refinerSdkEnv,
  runReleaseRefiner,
  type RefinerCommandRunner,
  type ReleaseAgentOutcome,
  type RunReleaseRefinerInput,
} from "./release-refiner.ts";
import type { RunResult } from "./run.ts";

const refinedCommitSha = "0123456789abcdef0123456789abcdef01234567";
const draft = {
  number: 1720,
  isDraft: true,
  headRefName: "release-please--branches--main",
  headRefOid: "1".repeat(40),
  isCrossRepository: false,
};
const refinedEnvelope = JSON.stringify({
  result: {
    status: "refined",
    prNumber: 1720,
    packagesRefined: ["webring"],
    commitSha: refinedCommitSha,
  },
});
const deferredEnvelope = '{"result":{"status":"deferred"}}';
const noOpenReleasePrEnvelope = '{"result":{"status":"no-open-release-pr"}}';

afterEach(() => vi.restoreAllMocks());

test("a human-ready release PR is frozen before invoking the refiner", async () => {
  const result = harness({
    preflight: readyReleasePrList,
  });
  expect(await runReleaseRefiner(result.input)).toBe("deferred");
  expect(result.agentCalls).toBe(0);
  expect(result.calls).toHaveLength(1);
});
const pendingReleasePrList: RunResult = {
  stdout: JSON.stringify([draft]),
  stderr: "",
  exitCode: 0,
};
const readyReleasePrList: RunResult = {
  ...pendingReleasePrList,
  stdout: JSON.stringify([{ ...draft, isDraft: false }]),
};
const noOpenReleasePrList: RunResult = {
  stdout: "[]",
  stderr: "",
  exitCode: 0,
};
const releasePr: RunResult = {
  stdout: JSON.stringify({
    ...draft,
    state: "OPEN",
    baseRefName: "main",
    headRefOid: refinedCommitSha,
    labels: [{ name: "autorelease: pending" }],
    body: [
      ":robot: Release notes hand-refined",
      "<details><summary>webring: 2.0.0</summary>",
    ].join("\n"),
  }),
  stderr: "",
  exitCode: 0,
};
const refinerCommit: RunResult = {
  stdout: JSON.stringify({
    sha: refinedCommitSha,
    commit: {
      author: {
        name: "release-please-refiner[bot]",
        email: "release-please-refiner@users.noreply.github.com",
      },
      message: "chore(root): refine release notes for 2026-08-28",
    },
    files: [{ filename: "packages/webring/CHANGELOG.md" }],
  }),
  stderr: "",
  exitCode: 0,
};
const refinedDraft = {
  ...pendingReleasePrList,
  stdout: JSON.stringify([{ ...draft, headRefOid: refinedCommitSha }]),
};
const manifest = { ...releasePr, stdout: '{"packages/webring":"2.0.0"}' };
const changelog = {
  ...releasePr,
  stdout: "# Changelog\n\n## [2.0.0](compare)",
};
// The exact error from Woodpecker pipelines 30694 and 30791.
const outputLimitError = new Error(
  "Incomplete response returned, reason: max_output_tokens",
);

type RecordedCall = {
  command: string[];
  env: Record<string, string>;
  unsetEnv: string[];
};
type HarnessInput = {
  agentOutcome?: ReleaseAgentOutcome;
  agentError?: Error;
  /** Errors for the first calls only; later calls succeed. */
  firstAgentErrors?: Error[];
  /** Outputs for the first calls only; later calls use `agentOutcome`. */
  firstAgentOutputs?: string[];
  commandResults?: RunResult[];
  preflight?: RunResult;
};

function harness(options: HarnessInput = {}): {
  input: RunReleaseRefinerInput;
  calls: RecordedCall[];
  cleaned: string[];
  agentCalls: number;
} {
  const calls: RecordedCall[] = [];
  const cleaned: string[] = [];
  const commandResults = [...(options.commandResults ?? [])];
  let preflightHandled = false;
  const execute: RefinerCommandRunner = (command, runOptions) => {
    calls.push({
      command,
      env: runOptions.env ?? {},
      unsetEnv: runOptions.unsetEnv ?? [],
    });
    if (!preflightHandled) {
      preflightHandled = true;
      return Promise.resolve(options.preflight ?? pendingReleasePrList);
    }
    if (
      command[2] === `repos/shepherdjerred/monorepo/commits/${draft.headRefOid}`
    ) {
      return Promise.resolve({
        ...refinerCommit,
        stdout: JSON.stringify({
          sha: draft.headRefOid,
          commit: {
            author: { name: "release-please", email: "bot@example.com" },
            message: "release",
          },
          files: [],
        }),
      });
    }
    const result = commandResults.shift();
    if (result === undefined) {
      throw new Error("test runner received an unexpected command");
    }
    return Promise.resolve(result);
  };
  const state = { agentCalls: 0 };
  const input: RunReleaseRefinerInput = {
    root: "/workspace",
    openCheckout: (head) => {
      expect([draft.headRefOid, refinedCommitSha]).toContain(head);
      const path = `/checkout-${String(cleaned.length)}`;
      return Promise.resolve({
        path,
        cleanup: () => {
          cleaned.push(path);
          return Promise.resolve();
        },
      });
    },
    prompt: "refine the release notes",
    env: { GH_TOKEN: "github-token", GIT_ASKPASS: "/tmp/askpass" },
    gateway: {
      url: "https://llm-gateway.example.ts.net",
      apiKey: "gateway-key",
      caller: "ci-release-refiner",
    },
    execute,
    runCodex: (received) => {
      expect(received.gateway.apiKey).toBe("gateway-key");
      expect(received.env["RELEASE_REFINER_CHECKOUT"]).toBe(
        `/checkout-${String(state.agentCalls)}`,
      );
      state.agentCalls += 1;
      if (options.agentError !== undefined) throw options.agentError;
      const firstError = options.firstAgentErrors?.[state.agentCalls - 1];
      if (firstError !== undefined) throw firstError;
      const firstOutput = options.firstAgentOutputs?.[state.agentCalls - 1];
      if (firstOutput !== undefined)
        return Promise.resolve({ kind: "completed", output: firstOutput });
      return Promise.resolve(
        options.agentOutcome ?? { kind: "completed", output: refinedEnvelope },
      );
    },
  };
  return {
    input,
    calls,
    cleaned,
    get agentCalls() {
      return state.agentCalls;
    },
  };
}

test("routes Codex through llm-gateway with caller and host attribution", () => {
  expect(
    gatewayCodexConfig({
      url: "https://llm-gateway.example.ts.net//",
      apiKey: "gateway-key",
      caller: "ci-release-refiner",
      host: "woodpecker-ci",
    }),
  ).toEqual({
    model_provider: "llm-gateway",
    model_providers: {
      "llm-gateway": {
        name: "llm-gateway",
        base_url: "https://llm-gateway.example.ts.net/openai/v1",
        wire_api: "responses",
        env_key: "CODEX_API_KEY",
        http_headers: {
          "X-LLM-Caller": "ci-release-refiner",
          "X-LLM-Host": "woodpecker-ci",
        },
      },
    },
    shell_environment_policy: {
      exclude: expect.arrayContaining(["CODEX_API_KEY", "LLM_GATEWAY_API_KEY"]),
    },
  });
  // The key itself never appears in configuration (it would land in argv).
  expect(
    JSON.stringify(
      gatewayCodexConfig({ url: "https://gw", apiKey: "gateway-key" }),
    ),
  ).not.toContain("gateway-key");
});

describe("release refiner provider selection", () => {
  test("constrains the native Codex response and still verifies GitHub", async () => {
    const run = vi.spyOn(Thread.prototype, "run").mockResolvedValue({
      items: [],
      finalResponse: refinedEnvelope,
      usage: null,
    });
    const testHarness = harness({ commandResults: [releasePr, refinerCommit] });
    delete testHarness.input.runCodex;

    expect(await runReleaseRefiner(testHarness.input)).toBe("codex");
    expect(run).toHaveBeenCalledWith(testHarness.input.prompt, {
      outputSchema: expect.objectContaining({
        type: "object",
        additionalProperties: false,
        required: ["result"],
        properties: {
          result: {
            anyOf: expect.arrayContaining([
              expect.objectContaining({
                additionalProperties: false,
                properties: expect.objectContaining({
                  commitSha: { type: "string", pattern: "^[0-9a-f]{40}$" },
                  packagesRefined: expect.objectContaining({ minItems: 1 }),
                }),
              }),
            ]),
          },
        },
      }),
    });
    expect(testHarness.calls).toHaveLength(4);
  });

  test("skips inference when release-please produced no pending PR", async () => {
    const testHarness = harness({ preflight: noOpenReleasePrList });

    expect(await runReleaseRefiner(testHarness.input)).toBe("none");
    expect(testHarness.agentCalls).toBe(0);
    expect(testHarness.calls).toHaveLength(1);
  });

  test("skips checkout and inference for a verified draft, even after an interrupted publication", async () => {
    const reads = [refinerCommit, manifest, changelog, releasePr];
    const fresh = harness({ preflight: refinedDraft, commandResults: reads });
    expect(await runReleaseRefiner(fresh.input)).toBe("none");
    expect(fresh.agentCalls).toBe(0);
    expect(fresh.cleaned).toEqual([]);
    expect(fresh.calls[3]?.command[2]).toBe(
      `repos/shepherdjerred/monorepo/contents/packages/webring/CHANGELOG.md?ref=${refinedCommitSha}`,
    );
    const retry = harness({
      firstAgentErrors: [outputLimitError],
      commandResults: [refinedDraft, ...reads],
    });
    expect(await runReleaseRefiner(retry.input)).toBe("none");
    expect(retry.agentCalls).toBe(1);
    expect(retry.cleaned).toEqual(["/checkout-0"]);
  });

  test("a previous version below a stale first heading cannot satisfy the fast path", async () => {
    const stale = { ...changelog, stdout: "## [1.0.0]\n## [2.0.0]" };
    const run = harness({
      preflight: refinedDraft,
      commandResults: [
        refinerCommit,
        manifest,
        stale,
        releasePr,
        refinerCommit,
      ],
    });
    expect(await runReleaseRefiner(run.input)).toBe("codex");
    expect(run.agentCalls).toBe(1);
  });

  test.each([
    {
      change: "moved head",
      stdout: releasePr.stdout.replace(refinedCommitSha, draft.headRefOid),
      error: "open pending release PR head",
    },
    {
      change: "unpublished body",
      stdout: releasePr.stdout.replace(
        "Release notes hand-refined",
        "generated",
      ),
      error: "does not match the refined version",
    },
    {
      change: "stale body",
      stdout: releasePr.stdout.replace("2.0.0", "1.0.0"),
      error: "does not match the refined version",
    },
  ])(
    "rejects a $change during the final draft check",
    async ({ stdout, error }) => {
      const run = harness({
        preflight: refinedDraft,
        commandResults: [
          refinerCommit,
          manifest,
          changelog,
          { ...releasePr, stdout },
        ],
      });
      await expect(runReleaseRefiner(run.input)).rejects.toThrow(error);
      expect(run.agentCalls).toBe(0);
      expect(run.cleaned).toEqual([]);
    },
  );

  test("uses only Codex SDK and independently verifies its result", async () => {
    const testHarness = harness({ commandResults: [releasePr, refinerCommit] });

    expect(await runReleaseRefiner(testHarness.input)).toBe("codex");
    expect(testHarness.agentCalls).toBe(1);
    expect(testHarness.calls.map((call) => call.command[0])).toEqual([
      "gh",
      "gh",
      "gh",
      "gh",
    ]);
    for (const call of testHarness.calls) {
      expect(call.unsetEnv).toContain("OPENAI_API_KEY");
      expect(call.unsetEnv).toContain("LLM_GATEWAY_API_KEY");
      expect(call.unsetEnv).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    }
  });

  test("independently verifies a no-open-release-pr result", async () => {
    const testHarness = harness({
      agentOutcome: { kind: "completed", output: noOpenReleasePrEnvelope },
      commandResults: [noOpenReleasePrList],
    });

    expect(await runReleaseRefiner(testHarness.input)).toBe("codex");
    expect(testHarness.calls).toHaveLength(3);
  });
});

describe("release refiner failure handling", () => {
  test("fails closed without invoking another provider", async () => {
    const testHarness = harness({ agentError: new Error("provider failed") });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "provider failed",
    );
    expect(testHarness.agentCalls).toBe(1);
  });

  test("starts over once, from a clean clone, after an output-limit stop", async () => {
    const testHarness = harness({
      firstAgentErrors: [outputLimitError],
      commandResults: [pendingReleasePrList, releasePr, refinerCommit],
    });

    expect(await runReleaseRefiner(testHarness.input)).toBe("codex");
    expect(testHarness.agentCalls).toBe(2);
    expect(testHarness.cleaned).toEqual(["/checkout-0", "/checkout-1"]);
  });

  test("fails closed when the second run also hits the output limit", async () => {
    const testHarness = harness({
      agentError: outputLimitError,
      commandResults: [pendingReleasePrList],
    });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "max_output_tokens",
    );
    expect(testHarness.agentCalls).toBe(2);
    expect(testHarness.cleaned).toEqual(["/checkout-0", "/checkout-1"]);
  });

  test("starts over once, from a clean clone, when it defers on a draft", async () => {
    const testHarness = harness({
      firstAgentOutputs: [deferredEnvelope],
      commandResults: [
        pendingReleasePrList,
        pendingReleasePrList,
        releasePr,
        refinerCommit,
      ],
    });
    expect(await runReleaseRefiner(testHarness.input)).toBe("codex");
    expect(testHarness.agentCalls).toBe(2);
    expect(testHarness.cleaned).toEqual(["/checkout-0", "/checkout-1"]);
  });

  test("fails closed when it defers on a draft twice", async () => {
    const testHarness = harness({
      agentOutcome: { kind: "completed", output: deferredEnvelope },
      commandResults: [
        pendingReleasePrList,
        pendingReleasePrList,
        pendingReleasePrList,
      ],
    });
    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "Refiner deferred without a ready PR",
    );
    expect(testHarness.agentCalls).toBe(2);
  });

  test("accepts a deferral when a human marked the PR ready mid-run", async () => {
    const testHarness = harness({
      agentOutcome: { kind: "completed", output: deferredEnvelope },
      commandResults: [readyReleasePrList, readyReleasePrList],
    });
    expect(await runReleaseRefiner(testHarness.input)).toBe("deferred");
    expect(testHarness.agentCalls).toBe(1);
  });

  test("fails closed on an invalid result envelope", async () => {
    const testHarness = harness({
      agentOutcome: { kind: "completed", output: "not-json" },
    });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "Codex release refiner exited 0 without a valid success envelope",
    );
  });

  test.each([
    {
      name: "pipeline 6151's truncated SHA",
      commitSha: "be50cf9780aed0c2c058c6f46f5f935dbd9396d",
      packagesRefined: ["webring"],
    },
    {
      name: "empty package set",
      commitSha: refinedCommitSha,
      packagesRefined: [],
    },
    {
      name: "duplicate packages",
      commitSha: refinedCommitSha,
      packagesRefined: ["webring", "webring"],
    },
  ])(
    "rejects $name before accepting remote work",
    async ({ commitSha, packagesRefined }) => {
      const testHarness = harness({
        agentOutcome: {
          kind: "completed",
          output: JSON.stringify({
            result: {
              status: "refined",
              prNumber: 1720,
              commitSha,
              packagesRefined,
            },
          }),
        },
      });
      await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
        "without a valid success envelope",
      );
      expect(testHarness.calls).toHaveLength(2);
    },
  );
});

describe("release refiner remote verification", () => {
  test("rejects a no-open result when GitHub has a pending release PR", async () => {
    const testHarness = harness({
      agentOutcome: { kind: "completed", output: noOpenReleasePrEnvelope },
      commandResults: [pendingReleasePrList],
    });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "reported no open release PR, but GitHub has one",
    );
  });

  test("rejects a result that does not match the release PR head", async () => {
    const mismatchedReleasePr = {
      ...releasePr,
      stdout: JSON.stringify({
        ...draft,
        state: "OPEN",
        baseRefName: "main",
        headRefOid: "abcdef0123456789abcdef0123456789abcdef01",
        labels: [{ name: "autorelease: pending" }],
        body: "<details><summary>webring: 2.0.0</summary>",
      }),
    };
    const testHarness = harness({ commandResults: [mismatchedReleasePr] });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "does not match the open pending release PR head",
    );
  });

  test("rejects a remote commit that changed another file", async () => {
    const mismatchedCommit = {
      ...refinerCommit,
      stdout: JSON.stringify({
        sha: refinedCommitSha,
        commit: {
          author: {
            name: "release-please-refiner[bot]",
            email: "release-please-refiner@users.noreply.github.com",
          },
          message: "chore(root): refine release notes for 2026-08-28",
        },
        files: [{ filename: "scripts/release/release.ts" }],
      }),
    };
    const testHarness = harness({
      commandResults: [releasePr, mismatchedCommit],
    });

    await expect(runReleaseRefiner(testHarness.input)).rejects.toThrow(
      "does not match the remote refiner commit and PR body",
    );
  });
});

describe("refinerSdkEnv", () => {
  const gitAuth = {
    env: {
      GH_TOKEN: "minted-token",
      GIT_ASKPASS: "/tmp/git-askpass.sh",
      GIT_TERMINAL_PROMPT: "0",
    },
  };

  test("withholds CI and inference credentials from tool subprocesses", () => {
    const environment = refinerSdkEnv(
      gitAuth,
      {},
      {
        PATH: "/usr/bin",
        GITHUB_APP_PRIVATE_KEY: "private-key",
        WOODPECKER_AGENT_SECRET: "agent-token",
        CLAUDE_CODE_OAUTH_TOKEN: "claude-token",
        OPENAI_API_KEY: "openai-key",
        LLM_GATEWAY_API_KEY: "gateway-key",
      },
    );

    expect(environment).toEqual({
      PATH: "/usr/bin",
      GH_TOKEN: "minted-token",
      GIT_ASKPASS: "/tmp/git-askpass.sh",
      GIT_TERMINAL_PROMPT: "0",
    });
  });

  test("keeps the process, TLS, and proxy settings Codex needs", () => {
    expect(
      refinerSdkEnv(
        gitAuth,
        {},
        {
          PATH: "/opt/mise/shims:/usr/bin",
          HOME: "/root",
          NODE_EXTRA_CA_CERTS: "/etc/ssl/ci.pem",
          HTTPS_PROXY: "http://proxy:3128",
          NO_PROXY: "localhost",
        },
      ),
    ).toMatchObject({
      PATH: "/opt/mise/shims:/usr/bin",
      HOME: "/root",
      NODE_EXTRA_CA_CERTS: "/etc/ssl/ci.pem",
      HTTPS_PROXY: "http://proxy:3128",
      NO_PROXY: "localhost",
    });
  });
});
