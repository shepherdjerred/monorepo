import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createTestBroker,
  waitForTask,
} from "#src/node/gates/gate.test-support.ts";
import { classifyTrackerCliArgs } from "#src/node/tracker-gate.ts";

async function withWorkDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "iris-tracker-gate-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("classifyTrackerCliArgs", () => {
  test("allows read-only and AI-team mutations without approval", () =>
    withWorkDir(async (workspaceDir) => {
      const instantCommands: readonly (readonly string[])[] = [
        ["--help"],
        ["whoami"],
        ["team", "list"],
        ["issue", "list", "--team", "SJ", "--limit", "5"],
        ["issue", "search", "minecraft", "--team", "SJ"],
        ["issue", "view", "SJ-400"],
        ["issue", "comment", "list", "SJ-400"],
        ["api", "issues.list", "--input-json", "{}"],
        ["issue", "create", "--team", "AI", "--title", "Improve DX"],
        ["issue", "update", "AI-42", "--state", "Done"],
        ["issue", "bulk-update", "AI-1", "AI-2", "--state", "Backlog"],
        ["issue", "comment", "add", "AI-42", "--body", "done"],
        ["issue", "relate", "AI-1", "AI-2", "--type", "blocks"],
        ["issue", "delete", "AI-9", "--expected-revision", "1"],
        ["label", "create", "--team", "AI", "--name", "dx"],
      ];

      for (const args of instantCommands) {
        const outcome = await classifyTrackerCliArgs(args, { workspaceDir });
        expect(outcome, args.join(" ")).toEqual({ decision: "allow" });
      }
    }));

  test("leaves easily undone SJ changes alone, except on heartbeats", () =>
    withWorkDir(async (workspaceDir) => {
      for (const args of [
        ["issue", "create", "--team", "SJ", "--title", "Search and Destroy"],
        ["issue", "update", "SJ-2", "--state", "Done"],
        ["issue", "comment", "add", "SJ-2", "--body", "done"],
        ["issue", "comment", "update", "c-1234", "--body", "fix typo"],
      ]) {
        expect(
          await classifyTrackerCliArgs(args, { workspaceDir }),
          args.join(" "),
        ).toEqual({ decision: "allow", blockedOnHeartbeat: true });
      }
    }));

  test("asks for changes to many issues, with a preview", () =>
    withWorkDir(async (workspaceDir) => {
      const draftPath = path.join(workspaceDir, "desc.md");
      await writeFile(draftPath, "Detailed body", "utf8");
      expect(
        await classifyTrackerCliArgs(
          [
            "issue",
            "bulk-update",
            "AI-1",
            "SJ-2",
            "--description-file",
            draftPath,
          ],
          { workspaceDir },
        ),
      ).toMatchObject({
        decision: "require_approval",
        descriptor: {
          kind: "tracker_write",
          scopeKey: "tracker:SJ:issue bulk-update",
          onceOnly: false,
          details: { bodyPreview: "Detailed body" },
        },
      });
    }));

  test("asks every time to delete, or for a raw API change", () =>
    withWorkDir(async (workspaceDir) => {
      for (const args of [
        ["issue", "delete", "SJ-400", "--expected-revision", "3"],
        ["issue", "comment", "delete", "comment-uuid-1"],
        ["view", "delete", "view-uuid-1"],
        ["api", "issues.delete", "--mutation", "--input-json", "{}"],
        ["api", "issues.update", "--mutation", "--input-json", "{}"],
      ]) {
        expect(
          await classifyTrackerCliArgs(args, { workspaceDir }),
          args.join(" "),
        ).toMatchObject({ descriptor: { onceOnly: true } });
      }
    }));

  test("blocks spoofed actor/url flags and file paths outside the workspace", () =>
    withWorkDir(async (workspaceDir) => {
      const spoofed = await classifyTrackerCliArgs(
        [
          "issue",
          "create",
          "--team",
          "AI",
          "--title",
          "x",
          "--actor-key",
          "foo",
        ],
        { workspaceDir },
      );
      expect(spoofed.decision).toBe("deny");

      const escapeDesc = await classifyTrackerCliArgs(
        [
          "issue",
          "create",
          "--team",
          "AI",
          "--title",
          "x",
          "--description-file",
          "/etc/passwd",
        ],
        { workspaceDir },
      );
      expect(escapeDesc.decision).toBe("deny");

      const escapeAttach = await classifyTrackerCliArgs(
        ["issue", "attach", "AI-1", "/etc/hosts"],
        { workspaceDir },
      );
      expect(escapeAttach.decision).toBe("deny");
    }));
});

describe("ApprovalBroker Tracker gating", () => {
  test("writes SJ issues freely in a chat and never on a heartbeat", () =>
    withWorkDir(async (irisHome) => {
      let autonomous = true;
      const executeHostCli = vi.fn(() =>
        Promise.resolve({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
      );
      const { store, broker, vault } = await createTestBroker(irisHome, {
        isAutonomousCall: () => autonomous,
        executeHostCli,
      });
      const run = (...args: string[]) =>
        broker.handleBrokerRequest({
          action: "host_cli",
          sessionId: "home",
          idempotencyKey: crypto.randomUUID(),
          tool: "tracker",
          args,
        });
      const create = ["issue", "create", "--team", "SJ", "--title", "Fair"];

      const blocked = await run(...create);
      expect(blocked.error).toContain("autonomous heartbeat");
      expect(executeHostCli).not.toHaveBeenCalled();

      autonomous = false;
      expect(await run(...create)).toMatchObject({ ok: true });
      const deletion = run("issue", "delete", "SJ-50");
      vault.deny(await waitForTask(broker));
      expect(await deletion).toMatchObject({ ok: false, decision: "deny" });
      expect(executeHostCli).toHaveBeenCalledTimes(1);
      store.close();
    }));
});
