import { describe, expect, test, vi } from "vitest";
import type { RegisterAgentExpandedInput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  DEFAULT_PR_LINK_TIMEOUT_MS,
  recordPrOwnershipForTarget,
  recordPrOwnershipLinks,
} from "#lib/agent/pr-link.ts";
import { makeMockRegisterOutput } from "./mock-registry.ts";

describe("recordPrOwnershipLinks", () => {
  test("records canonical PR refs with full Herdr metadata and 5000ms default timeout", async () => {
    const calls: {
      input: RegisterAgentExpandedInput;
      timeoutMs: number | null | undefined;
    }[] = [];

    const result = await recordPrOwnershipLinks({
      targets: [
        { ref: 6749, title: "PR Ownership" },
        { ref: "PR#6750", role: "creator", status: "claimed" },
      ],
      source: "toolkit:test",
      role: "owner",
      status: "claimed",
      cwd: "/Users/jerred/.herdr/worktrees/monorepo/pr-ownership",
      branch: "feat/pr-ownership",
      worktree: "/Users/jerred/.herdr/worktrees/monorepo/pr-ownership",
      repoHead: "deadbeef",
      env: {
        ANTIGRAVITY_CONVERSATION_ID: "a3676c31-020d-433c-8eee-adb173482e81",
        AGENT_LAUNCH_ID: "launch-99",
        HC_TERMINAL_ID: "t17v",
        HC_ADDRESS: "macbook/t17v",
        HERDR_SPACE_ID: "sp-1",
        HERDR_SPACE_NAME: "monorepo",
        HERDR_TAB_ID: "tb-1",
        HERDR_TAB_NAME: "pr-ownership",
        HERDR_PANE_ID: "p-1",
      },
      herdr: null,
      client: {
        register: async (input, options) => {
          calls.push({ input, timeoutMs: options?.timeoutMs });
          return makeMockRegisterOutput(input, {}, input.links?.length ?? 0);
        },
      },
    });

    expect(result).toEqual({
      recorded: true,
      agentKey: "antigravity:a3676c31-020d-433c-8eee-adb173482e81",
      refs: ["shepherdjerred/monorepo#6749", "shepherdjerred/monorepo#6750"],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.timeoutMs).toBe(DEFAULT_PR_LINK_TIMEOUT_MS);
    expect(calls[0]?.input).toMatchObject({
      agent: {
        key: "antigravity:a3676c31-020d-433c-8eee-adb173482e81",
        metadata: {
          hcTerminal: "t17v",
          hcAddress: "macbook/t17v",
          herdrSpace: "sp-1",
          herdrSpaceName: "monorepo",
          herdrTab: "tb-1",
          herdrTabName: "pr-ownership",
          herdrPane: "p-1",
          launchId: "launch-99",
          branch: "feat/pr-ownership",
          cwd: "/Users/jerred/.herdr/worktrees/monorepo/pr-ownership",
        },
      },
      links: [
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#6749",
          role: "owner",
          status: "claimed",
          title: "PR Ownership",
          url: "https://github.com/shepherdjerred/monorepo/pull/6749",
        },
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#6750",
          role: "creator",
          status: "claimed",
          url: "https://github.com/shepherdjerred/monorepo/pull/6750",
        },
      ],
    });
  });

  test("enriches missing Herdr location fields via Herdr port when HC_TERMINAL_ID is set", async () => {
    const captured: RegisterAgentExpandedInput[] = [];
    await recordPrOwnershipForTarget(6749, {
      source: "toolkit:pr-land",
      env: {
        CODEX_THREAD_ID: "thread-enrich",
        HC_TERMINAL_ID: "t5d",
      },
      cwd: "/repo",
      branch: "feat/enrich",
      worktree: "/repo",
      repoHead: "abc123",
      herdr: {
        get: async () => ({
          address: "karpathy/t5d",
          space: "sp-remote",
          tab: "tb-remote",
          app: "codex",
          state: "working",
          cwd: "/repo",
        }),
        locations: async () =>
          new Map([
            [
              "karpathy/t5d",
              {
                spaceId: "sp-remote",
                spaceName: "agents",
                tabId: "tb-remote",
                tabName: "ownership",
                pane: "p-remote",
              },
            ],
          ]),
      },
      client: {
        register: async (input) => {
          captured.push(input);
          return makeMockRegisterOutput(input, {}, 1);
        },
      },
    });
    expect(captured[0]?.agent.metadata).toMatchObject({
      hcTerminal: "t5d",
      hcAddress: "karpathy/t5d",
      herdrSpace: "sp-remote",
      herdrSpaceName: "agents",
      herdrTab: "tb-remote",
      herdrTabName: "ownership",
      herdrPane: "p-remote",
    });
  });
});

describe("recordPrOwnershipLinks error handling", () => {
  test("writes a concise stderr warning on best-effort failure and never throws", async () => {
    const warnings: string[] = [];
    const result = await recordPrOwnershipForTarget(6749, {
      source: "toolkit:ci-wait",
      env: { CODEX_THREAD_ID: "thread-err" },
      cwd: "/repo",
      branch: "feat/x",
      worktree: "/repo",
      repoHead: "abc",
      herdr: null,
      client: {
        register: () => Promise.reject(new Error("ECONNREFUSED")),
      },
      stderr: (line) => {
        warnings.push(line);
      },
    });
    expect(result.recorded).toBe(false);
    expect(result.warning).toBe(
      "toolkit: warning: failed to record PR ownership link: ECONNREFUSED",
    );
    expect(warnings).toEqual([
      "toolkit: warning: failed to record PR ownership link: ECONNREFUSED",
    ]);

    const quietWarnings: string[] = [];
    await recordPrOwnershipForTarget(6749, {
      source: "toolkit:ci-wait",
      env: { CODEX_THREAD_ID: "thread-err" },
      cwd: "/repo",
      branch: "feat/x",
      worktree: "/repo",
      repoHead: "abc",
      herdr: null,
      quiet: true,
      client: {
        register: () => Promise.reject(new Error("timeout")),
      },
      stderr: (line) => {
        quietWarnings.push(line);
      },
    });
    expect(quietWarnings).toEqual([]);
  });

  test("throws when bestEffort is false and skips silently outside agent environments in best-effort mode", async () => {
    await expect(
      recordPrOwnershipForTarget(6749, {
        source: "toolkit:pr-claim",
        env: { CODEX_THREAD_ID: "thread-strict" },
        cwd: "/repo",
        branch: "feat/x",
        worktree: "/repo",
        repoHead: "abc",
        herdr: null,
        bestEffort: false,
        client: {
          register: () => Promise.reject(new Error("registry down")),
        },
      }),
    ).rejects.toThrow("registry down");

    const register = vi.fn();
    const skipped = await recordPrOwnershipForTarget(6749, {
      source: "toolkit:ci-wait",
      env: { PATH: "/usr/bin" },
      cwd: "/repo",
      branch: "main",
      worktree: "/repo",
      repoHead: "abc",
      herdr: null,
      client: { register },
    });
    expect(skipped).toEqual({ recorded: false, agentKey: null, refs: [] });
    expect(register).not.toHaveBeenCalled();
  });
});
