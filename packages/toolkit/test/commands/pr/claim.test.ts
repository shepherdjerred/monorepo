import { describe, expect, test } from "vitest";
import type { RegisterAgentExpandedInput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  prClaimCommand,
  prUnclaimCommand,
} from "#commands/pr/ownership/claim.ts";
import { makeMockRegisterOutput } from "#test/lib/agent/mock-registry.ts";

describe("toolkit pr claim / unclaim", () => {
  test("claims and releases normalized PR refs with explicit role=owner and fails visibly on errors", async () => {
    const registered: RegisterAgentExpandedInput[] = [];
    const output: string[] = [];
    const client = {
      register: async (input: RegisterAgentExpandedInput) => {
        registered.push(input);
        return makeMockRegisterOutput(input, {}, input.links?.length ?? 0);
      },
    };
    const env = { CODEX_THREAD_ID: "thread-claim-1", HC_TERMINAL_ID: "t5d" };

    const claimed = await prClaimCommand(
      ["6749", "PR#6750", "https://github.com/shepherdjerred/dotfiles/pull/9"],
      { note: "Taking over CI fixes", json: true },
      {
        env,
        cwd: "/repo",
        client,
        herdr: null,
        stdout: (line) => {
          output.push(line);
        },
      },
    );

    expect(claimed).toEqual({
      ok: true,
      action: "claim",
      agentKey: "codex:thread-claim-1",
      refs: [
        "shepherdjerred/monorepo#6749",
        "shepherdjerred/monorepo#6750",
        "shepherdjerred/dotfiles#9",
      ],
      note: "Taking over CI fixes",
    });
    expect(registered[0]?.links).toEqual([
      expect.objectContaining({
        kind: "pr",
        ref: "shepherdjerred/monorepo#6749",
        role: "owner",
        status: "claimed",
        metadata: { note: "Taking over CI fixes" },
      }),
      expect.objectContaining({
        kind: "pr",
        ref: "shepherdjerred/monorepo#6750",
        role: "owner",
        status: "claimed",
        metadata: { note: "Taking over CI fixes" },
      }),
      expect.objectContaining({
        kind: "pr",
        ref: "shepherdjerred/dotfiles#9",
        role: "owner",
        status: "claimed",
        url: "https://github.com/shepherdjerred/dotfiles/pull/9",
      }),
    ]);

    const released = await prUnclaimCommand(
      ["6749"],
      { repo: "shepherdjerred/monorepo", json: false },
      {
        env,
        cwd: "/repo",
        client,
        herdr: null,
        stdout: (line) => {
          output.push(line);
        },
      },
    );
    expect(released.action).toBe("unclaim");
    expect(registered[1]?.links?.[0]).toMatchObject({
      ref: "shepherdjerred/monorepo#6749",
      role: "owner",
      status: "released",
    });
    expect(output[1]).toContain("Released 1 PR(s)");

    // Rejects invalid ref and empty args before calling client.
    await expect(
      prClaimCommand(
        ["not-a-pr"],
        { json: false },
        { env, client, herdr: null },
      ),
    ).rejects.toThrow("Invalid pull request reference");
    await expect(
      prClaimCommand([], { json: false }, { env, client, herdr: null }),
    ).rejects.toThrow("at least one pull request");

    // Non-best-effort: surfaces registry failure loudly.
    await expect(
      prClaimCommand(
        ["6749"],
        { json: false },
        {
          env,
          cwd: "/repo",
          herdr: null,
          client: {
            register: () => Promise.reject(new Error("503 unavailable")),
          },
        },
      ),
    ).rejects.toThrow("503 unavailable");
  });
});
