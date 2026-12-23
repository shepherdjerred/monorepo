import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type {
  AckWakeupInput,
  AgentWakeup,
} from "@shepherdjerred/agent-identity/wakeup-contract";
import { runAgentDaemonOnce } from "#lib/agent/daemon.ts";
import { deliverPendingWakeups } from "#lib/agent/daemon/wakeups-delivery.ts";
import type { HerdrTerminal } from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  writeLocalSessionRecord,
} from "#lib/agent/state.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeWakeup(overrides: Partial<AgentWakeup> = {}): AgentWakeup {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    agentId: "22222222-2222-4222-8222-222222222222",
    agentKey: "codex:sess-1",
    hostname: "karpathy.local",
    machineId: "karpathy",
    hcTerminal: "t1",
    hcAddress: "karpathy/t1",
    prNumber: 6749,
    eventKind: "pr-merge-conflict",
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    status: "pending",
    message: "PR #6749 conflicts with main (bbbbbbb). Rebase and push.",
    metadata: {},
    suppressedReason: null,
    deliveryError: null,
    attemptCount: 0,
    claimedAt: "2026-12-22T20:00:00.000Z",
    deliveredAt: null,
    expiresAt: "2026-12-23T20:00:00.000Z",
    createdAt: "2026-12-22T20:00:00.000Z",
    updatedAt: "2026-12-22T20:00:00.000Z",
    ...overrides,
  };
}

function makeTerminal(
  bare: string,
  state: string | null = "idle",
  app = "codex",
): HerdrTerminal {
  return {
    address: bare,
    bare,
    machine: null,
    app,
    state,
    cwd: "/repo",
    where: null,
  };
}

describe("deliverPendingWakeups", () => {
  test("delivers to active/idle terminals without --force and suppresses blocked, vanished, or reassigned terminals", async () => {
    const sent: { address: string; text: string; force: boolean }[] = [];
    const acks: AckWakeupInput[] = [];
    const wakeups = [
      makeWakeup({
        id: "11111111-1111-4111-8111-111111111101",
        agentKey: "codex:live-idle",
        hcTerminal: "t1",
        message: "Wake live idle agent",
      }),
      makeWakeup({
        id: "11111111-1111-4111-8111-111111111102",
        agentKey: "claude-code:blocked-ls",
        hcTerminal: "t2",
        message: "Must never reach blocked terminal",
      }),
      makeWakeup({
        id: "11111111-1111-4111-8111-111111111103",
        agentKey: "claude-code:blocked-get",
        hcTerminal: "t3",
        message: "Must never reach live-blocked terminal",
      }),
      makeWakeup({
        id: "11111111-1111-4111-8111-111111111104",
        agentKey: "codex:vanished",
        hcTerminal: "t99",
        message: "Missing terminal",
      }),
      makeWakeup({
        id: "11111111-1111-4111-8111-111111111105",
        agentKey: "codex:old-owner",
        hcTerminal: "t4",
        message: "Reused terminal",
      }),
    ];

    const result = await deliverPendingWakeups({
      hostname: "karpathy.local",
      machineId: "karpathy",
      terminals: [
        makeTerminal("t1", "idle"),
        makeTerminal("t2", "blocked"),
        makeTerminal("t3", "working"),
        makeTerminal("t4", "working"),
      ],
      bareShells: new Set<string>(),
      liveSnapshots: [
        {
          herdrCoreId: "karpathy",
          hcTerminal: "t1",
          hcAddress: "t1",
          agentKey: "codex:live-idle",
        },
        {
          herdrCoreId: "karpathy",
          hcTerminal: "t4",
          hcAddress: "t4",
          agentKey: "codex:different-owner",
        },
      ],
      herdr: {
        get: async (address) => ({
          address,
          space: null,
          tab: null,
          app: "codex",
          state: address === "t3" ? "blocked" : "idle",
          cwd: "/repo",
        }),
        send: async (address, text, force) => {
          sent.push({ address, text, force });
          return { exitCode: 0, stdout: "{}", stderr: "" };
        },
      },
      claimPendingWakeups: async () => ({ items: wakeups }),
      ackWakeup: async (input) => {
        acks.push(input);
        return { wakeup: makeWakeup({ id: input.id, status: "delivered" }) };
      },
    });

    expect(result).toEqual({
      claimedCount: 5,
      deliveredCount: 1,
      suppressedCount: 4,
      failedCount: 0,
      warnings: [],
    });
    expect(sent).toEqual([
      { address: "t1", text: "Wake live idle agent", force: false },
    ]);
    expect(acks).toEqual([
      { id: "11111111-1111-4111-8111-111111111101", outcome: "delivered" },
      {
        id: "11111111-1111-4111-8111-111111111102",
        outcome: "suppressed",
        reason: "terminal_blocked",
      },
      {
        id: "11111111-1111-4111-8111-111111111103",
        outcome: "suppressed",
        reason: "terminal_blocked",
      },
      {
        id: "11111111-1111-4111-8111-111111111104",
        outcome: "suppressed",
        reason: "terminal_not_live",
      },
      {
        id: "11111111-1111-4111-8111-111111111105",
        outcome: "suppressed",
        reason: "terminal_reused_by_other_agent",
      },
    ]);
  });

  test("records failed ack on hc send error and suppresses when hc send refuses blocked", async () => {
    const acks: AckWakeupInput[] = [];
    const result = await deliverPendingWakeups({
      hostname: "macbook.local",
      machineId: "macbook",
      terminals: [makeTerminal("t1", "working"), makeTerminal("t2", "working")],
      bareShells: new Set<string>(),
      liveSnapshots: [],
      herdr: {
        send: async (address) =>
          address === "t1"
            ? {
                exitCode: 1,
                stdout: "",
                stderr:
                  "terminal is blocked waiting for a person; pass --force",
              }
            : { exitCode: 1, stdout: "", stderr: "socket disconnected" },
      },
      claimPendingWakeups: async () => ({
        items: [
          makeWakeup({
            id: "11111111-1111-4111-8111-111111111111",
            hcTerminal: "t1",
          }),
          makeWakeup({
            id: "11111111-1111-4111-8111-111111111112",
            hcTerminal: "t2",
          }),
        ],
      }),
      ackWakeup: async (input) => {
        acks.push(input);
        return { wakeup: makeWakeup({ id: input.id }) };
      },
    });

    expect(result.deliveredCount).toBe(0);
    expect(result.suppressedCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(acks).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        outcome: "suppressed",
        reason: "herdr_refused_blocked",
      },
      {
        id: "11111111-1111-4111-8111-111111111112",
        outcome: "failed",
        reason: "socket disconnected",
      },
    ]);
  });

  test("does not crash daemon tick when claimPendingWakeups fails", async () => {
    const result = await deliverPendingWakeups({
      hostname: "macbook",
      machineId: "macbook",
      terminals: [],
      bareShells: new Set<string>(),
      liveSnapshots: [],
      herdr: {
        send: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      },
      claimPendingWakeups: async () => {
        throw new Error("Hub unavailable (503)");
      },
      ackWakeup: async () => ({ wakeup: makeWakeup() }),
    });
    expect(result.claimedCount).toBe(0);
    expect(result.warnings[0]).toContain("Hub unavailable (503)");
  });
});

describe("runAgentDaemonOnce wakeup integration", () => {
  test("integrates with runAgentDaemonOnce to claim, send, and acknowledge wakeups", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-wakeup-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);
    await writeLocalSessionRecord(paths.sessionsDir, "t7", {
      agentKey: "codex:sess-7",
      harness: "codex",
      sessionId: "sess-7",
      hcTerminal: "t7",
      hcAddress: "karpathy/t7",
      herdrCoreId: "karpathy",
    });

    const sent: string[] = [];
    const acks: AckWakeupInput[] = [];
    const report = await runAgentDaemonOnce({
      paths,
      hostname: "karpathy.local",
      machineId: "karpathy",
      platform: "darwin",
      now: () => new Date("2026-12-22T20:00:00.000Z"),
      gitProbe: null,
      herdr: {
        list: async () => ({
          machines: ["karpathy"],
          terminals: [makeTerminal("t7", "idle", "codex")],
        }),
        bareShells: async () => new Set<string>(),
        locations: async () => new Map(),
        send: async (address, text, force) => {
          sent.push(`${address}:${String(force)}:${text}`);
          return { exitCode: 0, stdout: "{}", stderr: "" };
        },
      },
      client: {
        heartbeatBatch: async () => ({
          processed: 1,
          endedKeys: [],
          snapshotsRecorded: 1,
        }),
        claimPendingWakeups: async () => ({
          items: [
            makeWakeup({
              agentKey: "codex:sess-7",
              hcTerminal: "t7",
              hcAddress: "karpathy/t7",
              message: "PR #6749 conflicts with main.",
            }),
          ],
        }),
        ackWakeup: async (input) => {
          acks.push(input);
          return { wakeup: makeWakeup({ status: "delivered" }) };
        },
      },
    });

    expect(report.wakeupsDelivered).toBe(1);
    expect(report.wakeupsSuppressed).toBe(0);
    expect(sent).toEqual(["t7:false:PR #6749 conflicts with main."]);
    expect(acks).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        outcome: "delivered",
      },
    ]);
  });
});
