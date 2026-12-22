import { describe, expect, test, vi } from "vitest";
import type {
  RegisterAgentExpandedInput,
  UpsertAgentLinksExpandedInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import {
  prHandoffCommand,
  type PrHandoffAgentsPort,
  type PrHandoffHerdrPort,
} from "#commands/pr/ownership/handoff.ts";
import {
  makeMockAgentRecord,
  makeMockRegisterOutput,
} from "#test/lib/agent/mock-registry.ts";

function makeHandoffHarness(
  options: {
    readonly terminalState?: string;
    readonly agentStatus?: "active" | "idle" | "blocked";
    readonly live?: boolean;
    readonly agentMachine?: string;
    readonly terminalMachine?: string;
  } = {},
) {
  const agentMachine = options.agentMachine ?? "karpathy";
  const terminalMachine = options.terminalMachine ?? agentMachine;
  const targetAgent = makeMockAgentRecord({
    key: "codex:target-agent",
    harness: "codex",
    herdrCoreId: agentMachine,
    machineId: agentMachine,
    hostname: agentMachine,
    hcTerminal: "t5d",
    hcAddress: `${agentMachine}/t5d`,
    status: options.agentStatus ?? "idle",
    terminalState: options.terminalState ?? "idle",
  });

  const upserts: UpsertAgentLinksExpandedInput[] = [];
  const registers: RegisterAgentExpandedInput[] = [];
  const sends: { address: string; text: string; force: boolean }[] = [];

  const agents: PrHandoffAgentsPort = {
    resolveTarget: async () => ({
      parsed: {
        kind: "hc_address",
        hcAddress: "karpathy/t5d",
        coreId: "karpathy",
        terminalId: "t5d",
      },
      agents: [targetAgent],
      primaryAgent: targetAgent,
      matchedVia: "hc_address",
    }),
    byKey: async () => ({
      agent: targetAgent,
      worktrees: [],
      links: [],
      linksByKind: {},
      plans: [],
      children: [],
      snapshots: [],
      priority: null,
      usage: null,
    }),
    list: async () => ({
      items: [targetAgent],
      nextCursor: null,
      total: 1,
      countsByKey: {},
      prioritiesByKey: {},
      topLinksByKey: {},
      usageByKey: {},
    }),
    upsertLinks: async (input) => {
      upserts.push(input);
      return { agentKey: input.agentKey, links: [] };
    },
    register: async (input) => {
      registers.push(input);
      return makeMockRegisterOutput(input, {}, input.links?.length ?? 0);
    },
  };

  const isLive = options.live !== false;
  const herdr: PrHandoffHerdrPort = {
    list: async () => ({
      machines: [terminalMachine],
      terminals: isLive
        ? [
            {
              address: `${terminalMachine}/t5d`,
              bare: "t5d",
              machine: terminalMachine,
              app: "codex",
              state: options.terminalState ?? "idle",
              cwd: "/repo",
              where: null,
            },
          ]
        : [],
    }),
    get: async (addr) =>
      isLive && addr === `${terminalMachine}/t5d`
        ? {
            address: `${terminalMachine}/t5d`,
            space: "sp-1",
            tab: "tb-1",
            app: "codex",
            state: options.terminalState ?? "idle",
            cwd: "/repo",
          }
        : null,
    locations: async () => new Map(),
    send: async (address, text, force) => {
      sends.push({ address, text, force });
      return { exitCode: 0, stdout: "{}", stderr: "" };
    },
  };

  return { agents, herdr, upserts, registers, sends, targetAgent };
}

describe("toolkit pr handoff", () => {
  test("transfers ownership, releases caller claim, and delivers structured message with force=false", async () => {
    const { agents, herdr, upserts, registers, sends } = makeHandoffHarness();
    const out: string[] = [];

    const result = await prHandoffCommand(
      ["6749", "PR#6750"],
      {
        to: "karpathy/t5d",
        message: "CI needs a quick rebase",
        dryRun: false,
        json: false,
      },
      {
        openAgentsClient: async () => agents,
        herdr,
        env: { ANTIGRAVITY_CONVERSATION_ID: "caller-uuid" },
        cwd: "/repo",
        stdout: (line) => {
          out.push(line);
        },
      },
    );

    expect(result).toMatchObject({
      ok: true,
      dryRun: false,
      targetAgentKey: "codex:target-agent",
      targetAddress: "karpathy/t5d",
      refs: ["shepherdjerred/monorepo#6749", "shepherdjerred/monorepo#6750"],
      callerReleased: "antigravity:caller-uuid",
      delivered: true,
    });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      agentKey: "codex:target-agent",
      links: [
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#6749",
          role: "owner",
          status: "claimed",
        },
        {
          kind: "pr",
          ref: "shepherdjerred/monorepo#6750",
          role: "owner",
          status: "claimed",
        },
      ],
    });
    expect(registers).toHaveLength(1);
    expect(registers[0]).toMatchObject({
      agent: { key: "antigravity:caller-uuid" },
      links: [
        {
          ref: "shepherdjerred/monorepo#6749",
          role: "owner",
          status: "released",
        },
        {
          ref: "shepherdjerred/monorepo#6750",
          role: "owner",
          status: "released",
        },
      ],
    });
    expect(sends).toHaveLength(1);
    expect(sends[0]?.force).toBe(false);
    expect(sends[0]?.address).toBe("karpathy/t5d");
    expect(sends[0]?.text).toContain("[PR OWNERSHIP HANDOFF]");
    expect(sends[0]?.text).toContain("shepherdjerred/monorepo#6749");
    expect(sends[0]?.text).toContain("CI needs a quick rebase");
    expect(out[0]).toContain("Handed off");
  });

  test("refuses blocked targets without mutating registry or calling hc send --force", async () => {
    const blockedLive = makeHandoffHarness({ terminalState: "blocked" });
    await expect(
      prHandoffCommand(
        ["6749"],
        { to: "karpathy/t5d", dryRun: false, json: false },
        {
          openAgentsClient: async () => blockedLive.agents,
          herdr: blockedLive.herdr,
          env: { PATH: "/usr/bin" },
          cwd: "/repo",
        },
      ),
    ).rejects.toThrow(/blocked/u);
    expect(blockedLive.upserts).toHaveLength(0);
    expect(blockedLive.sends).toHaveLength(0);

    const blockedByAgent = makeHandoffHarness({
      terminalState: "idle",
      agentStatus: "blocked",
    });
    await expect(
      prHandoffCommand(
        ["6749"],
        { to: "codex:target-agent", dryRun: false, json: false },
        {
          openAgentsClient: async () => blockedByAgent.agents,
          herdr: blockedByAgent.herdr,
          env: { PATH: "/usr/bin" },
          cwd: "/repo",
        },
      ),
    ).rejects.toThrow(/blocked/u);
    expect(blockedByAgent.upserts).toHaveLength(0);
    expect(blockedByAgent.sends).toHaveLength(0);
  });

  test("supports --dry-run without mutating registry or sending, and refuses non-live targets", async () => {
    const { agents, herdr, upserts, registers, sends } = makeHandoffHarness();
    const out: string[] = [];
    const preview = await prHandoffCommand(
      ["6749"],
      { to: "codex:target-agent", dryRun: true, json: true },
      {
        openAgentsClient: async () => agents,
        herdr,
        env: { CODEX_THREAD_ID: "caller-2" },
        cwd: "/repo",
        stdout: (line) => {
          out.push(line);
        },
      },
    );
    expect(preview.dryRun).toBe(true);
    expect(preview.delivered).toBe(false);
    expect(upserts).toHaveLength(0);
    expect(registers).toHaveLength(0);
    expect(sends).toHaveLength(0);
    expect(JSON.parse(out[0] ?? "{}")).toMatchObject({
      dryRun: true,
      targetAgentKey: "codex:target-agent",
    });

    const dead = makeHandoffHarness({ live: false });
    const sendSpy = vi.spyOn(dead.herdr, "send");
    await expect(
      prHandoffCommand(
        ["6749"],
        { to: "codex:target-agent", dryRun: false, json: false },
        {
          openAgentsClient: async () => dead.agents,
          herdr: dead.herdr,
          env: { PATH: "/usr/bin" },
          cwd: "/repo",
        },
      ),
    ).rejects.toThrow(/not live/u);
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe("toolkit pr handoff machine matching", () => {
  test("refuses cross-machine bare terminal fallback when target machine differs", async () => {
    const { agents, herdr, upserts, sends } = makeHandoffHarness({
      agentMachine: "macbook",
      terminalMachine: "karpathy",
    });

    await expect(
      prHandoffCommand(
        ["6749"],
        { to: "codex:target-agent", dryRun: false, json: false },
        {
          openAgentsClient: async () => agents,
          herdr,
          hostMachineId: "macbook",
          env: { PATH: "/usr/bin" },
          cwd: "/repo",
        },
      ),
    ).rejects.toThrow(/not live/u);
    expect(upserts).toHaveLength(0);
    expect(sends).toHaveLength(0);
  });
});
