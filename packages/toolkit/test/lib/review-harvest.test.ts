import { afterEach, describe, expect, test, vi } from "vitest";
import {
  parseMaxBlockingPriority,
  reviewRecheckCommand,
} from "#commands/pr/review.ts";
import { handlePrCommand } from "#handlers/pr.ts";
import {
  CODE_REVIEW_GATE_CONTEXT,
  codeReviewHarvestVerdict,
  prCodeReviewWorkflowId,
  nextPageUrl,
} from "#lib/review/harvest.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

test("declares the required Temporal code-review gate context", () => {
  expect(CODE_REVIEW_GATE_CONTEXT).toBe("ci/code-review");
});

describe("prCodeReviewWorkflowId", () => {
  test("matches Temporal's per-PR workflow ID format", () => {
    const sha = "a".repeat(40);
    expect(prCodeReviewWorkflowId("shepherdjerred/monorepo", 42, sha)).toBe(
      `pr-code-review/shepherdjerred/monorepo/42/${sha}`,
    );
  });

  test("rejects malformed repository slugs", () => {
    expect(() => prCodeReviewWorkflowId("monorepo", 42, "abc")).toThrow(
      "Expected <owner>/<repo>",
    );
    expect(() => prCodeReviewWorkflowId("a/b/c", 42, "abc")).toThrow(
      "Expected <owner>/<repo>",
    );
  });
});

describe("codeReviewHarvestVerdict", () => {
  test("marks failing ci/code-review with zero blocking findings retryable", () => {
    expect(
      codeReviewHarvestVerdict({
        gate: { state: "failure", targetUrl: null },
        blockingCount: 0,
      }),
    ).toEqual({ retryable: true });
  });

  test("refuses non-failing or still-blocked ci/code-review statuses", () => {
    expect(
      codeReviewHarvestVerdict({
        gate: { state: "failure", targetUrl: null },
        blockingCount: 1,
      }),
    ).toEqual({ retryable: false, reason: "1 blocking finding(s) remain" });
    expect(
      codeReviewHarvestVerdict({
        gate: { state: "pending", targetUrl: null },
        blockingCount: 0,
      }),
    ).toEqual({ retryable: false, reason: "gate is pending" });
    expect(
      codeReviewHarvestVerdict({
        gate: null,
        blockingCount: 0,
      }),
    ).toEqual({ retryable: false, reason: "no gate status" });
  });
});

describe("reviewRecheckCommand", () => {
  const head = "b".repeat(40);

  test("infers the open PR, signals Temporal recheckReview, and supports JSON output", async () => {
    const priorTemporalEnv = {
      TEMPORAL_ADDRESS: Bun.env["TEMPORAL_ADDRESS"],
      TEMPORAL_NAMESPACE: Bun.env["TEMPORAL_NAMESPACE"],
      TEMPORAL_TLS: Bun.env["TEMPORAL_TLS"],
    };
    delete Bun.env["TEMPORAL_ADDRESS"];
    delete Bun.env["TEMPORAL_NAMESPACE"];
    delete Bun.env["TEMPORAL_TLS"];
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    const spawned: {
      cmd: string[];
      env: Record<string, string | undefined>;
    }[] = [];
    try {
      await reviewRecheckCommand(
        undefined,
        { json: true },
        {
          resolvePr: async (prNumber, repo) => {
            expect(prNumber).toBeUndefined();
            expect(repo).toBe("shepherdjerred/monorepo");
            return 128;
          },
          getToken: () => "ghs_secret_token_value",
          fetchHead: async ({ repo, number, token }) => {
            expect(repo).toBe("shepherdjerred/monorepo");
            expect(number).toBe(128);
            expect(token).toBe("ghs_secret_token_value");
            return head;
          },
          resolveTemporalCredentials: () => Promise.resolve(),
          lookupTemporalExecutable: (executable) => {
            expect(executable).toBe("temporal");
            return "/usr/local/bin/temporal";
          },
          spawnSync: (cmd, options) => {
            spawned.push({ cmd, env: options.env });
            return {
              exitCode: 0,
              stdout: new Uint8Array(),
              stderr: new Uint8Array(),
            };
          },
        },
      );
    } finally {
      if (priorTemporalEnv.TEMPORAL_ADDRESS === undefined) {
        delete Bun.env["TEMPORAL_ADDRESS"];
      } else {
        Bun.env["TEMPORAL_ADDRESS"] = priorTemporalEnv.TEMPORAL_ADDRESS;
      }
      if (priorTemporalEnv.TEMPORAL_NAMESPACE === undefined) {
        delete Bun.env["TEMPORAL_NAMESPACE"];
      } else {
        Bun.env["TEMPORAL_NAMESPACE"] = priorTemporalEnv.TEMPORAL_NAMESPACE;
      }
      if (priorTemporalEnv.TEMPORAL_TLS === undefined) {
        delete Bun.env["TEMPORAL_TLS"];
      } else {
        Bun.env["TEMPORAL_TLS"] = priorTemporalEnv.TEMPORAL_TLS;
      }
    }

    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.cmd).toEqual([
      "/usr/local/bin/temporal",
      "--namespace",
      "prod",
      "workflow",
      "signal",
      "--workflow-id",
      `pr-code-review/shepherdjerred/monorepo/128/${head}`,
      "--name",
      "recheckReview",
    ]);
    expect(spawned[0]?.env["TEMPORAL_ADDRESS"]).toBe(
      "temporal.tailnet-1a49.ts.net:443",
    );
    expect(spawned[0]?.env["TEMPORAL_TLS"]).toBe("true");
    expect(spawned[0]?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
    expect(JSON.parse(logs[0] ?? "{}")).toEqual({
      repo: "shepherdjerred/monorepo",
      pr: 128,
      head,
      workflowId: `pr-code-review/shepherdjerred/monorepo/128/${head}`,
      signal: "recheckReview",
      signaled: true,
    });

    await reviewRecheckCommand(
      "128",
      {},
      {
        env: { PATH: "/usr/local/bin", TEMPORAL_ADDRESS: "127.0.0.1:7233" },
        resolvePr: async () => 128,
        getToken: () => "ghs_secret_token_value",
        fetchHead: async () => head,
        resolveTemporalCredentials: () => Promise.resolve(),
        lookupTemporalExecutable: () => "/usr/local/bin/temporal",
        spawnSync: (cmd, options) => {
          spawned.push({ cmd, env: options.env });
          return {
            exitCode: 0,
            stdout: new Uint8Array(),
            stderr: new Uint8Array(),
          };
        },
      },
    );
    expect(spawned[1]?.cmd).toEqual([
      "/usr/local/bin/temporal",
      "--namespace",
      "prod",
      "workflow",
      "signal",
      "--workflow-id",
      `pr-code-review/shepherdjerred/monorepo/128/${head}`,
      "--name",
      "recheckReview",
    ]);
    expect(spawned[1]?.env["TEMPORAL_ADDRESS"]).toBe("127.0.0.1:7233");
    expect(spawned[1]?.env["TEMPORAL_TLS"]).toBeUndefined();
    expect(spawned[1]?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
  });

  test("redacts tokens from failed temporal signal stderr", async () => {
    const secret = "ghs_super_secret_token_123456";
    await expect(
      reviewRecheckCommand(
        "55",
        {},
        {
          resolvePr: async () => 55,
          getToken: () => secret,
          fetchHead: async () => head,
          resolveTemporalCredentials: () => Promise.resolve(),
          lookupTemporalExecutable: () => "/usr/local/bin/temporal",
          spawnSync: () => ({
            exitCode: 1,
            stdout: new Uint8Array(),
            stderr: new TextEncoder().encode(
              `workflow not found (auth ${secret})`,
            ),
          }),
        },
      ),
    ).rejects.toThrow("workflow not found (auth [REDACTED])");
  });

  test("surfaces recheck in toolkit pr review --help", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    await handlePrCommand("review", ["--help"]);
    expect(logs.join("\n")).toContain("recheck [PR]");
  });
});

test("rejects malformed blocking-priority configuration", () => {
  expect(() => parseMaxBlockingPriority("2foo")).toThrow(
    "REVIEW_MAX_BLOCKING_PRIORITY must be an integer in [0,3]",
  );
});

describe("nextPageUrl", () => {
  test("follows the next link when the statuses span pages", () => {
    expect(
      nextPageUrl(
        '<https://api.github.com/repositories/1/commits/abc/status?page=2>; rel="next", ' +
          '<https://api.github.com/repositories/1/commits/abc/status?page=9>; rel="last"',
      ),
    ).toBe("https://api.github.com/repositories/1/commits/abc/status?page=2");
  });

  test("stops on the last page, which carries prev and first but no next", () => {
    expect(
      nextPageUrl(
        '<https://api.github.com/repositories/1/commits/abc/status?page=8>; rel="prev", ' +
          '<https://api.github.com/repositories/1/commits/abc/status?page=1>; rel="first"',
      ),
    ).toBeNull();
  });

  test("stops when the response carries no Link header at all", () => {
    expect(nextPageUrl(null)).toBeNull();
  });
});
