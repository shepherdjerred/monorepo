import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { waitForPendingApprovals } from "#src/node/gates/gate.test-support.ts";
import { classifyTrackerCliArgs } from "#src/node/tracker-gate.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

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
        expect(outcome, args.join(" ")).toEqual({
          ok: true,
          needsApproval: false,
        });
      }
    }));

  test("gates SJ mutations with preview and timed grant support", () =>
    withWorkDir(async (workspaceDir) => {
      const draftPath = path.join(workspaceDir, "desc.md");
      await writeFile(draftPath, "Detailed issue body for SnD mode", "utf8");

      const createRes = await classifyTrackerCliArgs(
        [
          "issue",
          "create",
          "--team",
          "SJ",
          "--title",
          "Add Search and Destroy mode",
          "--project",
          "the-storm",
          "--label",
          "gameplay",
          "--description-file",
          draftPath,
        ],
        { workspaceDir },
      );
      expect(createRes.ok).toBe(true);
      if (!createRes.ok || !createRes.needsApproval) {
        throw new Error("Expected approval descriptor");
      }
      expect(createRes.descriptor.kind).toBe("tracker_write");
      expect(createRes.descriptor.scopeKey).toBe("tracker:SJ");
      expect(createRes.descriptor.details["allowTimedGrant"]).toBe(true);
      expect(createRes.descriptor.details["bodyPreview"]).toBe(
        "Detailed issue body for SnD mode",
      );
      expect(createRes.descriptor.details["project"]).toBe("the-storm");

      const mixedBulk = await classifyTrackerCliArgs(
        ["issue", "bulk-update", "AI-1", "SJ-2", "--state", "Backlog"],
        { workspaceDir },
      );
      expect(mixedBulk.ok && mixedBulk.needsApproval).toBe(true);

      const uuidComment = await classifyTrackerCliArgs(
        ["issue", "comment", "update", "c-1234", "--body", "fix typo"],
        { workspaceDir },
      );
      expect(uuidComment.ok && uuidComment.needsApproval).toBe(true);
    }));

  test("requires Approve Once (no timed grant) for SJ/UUID/view deletes", () =>
    withWorkDir(async (workspaceDir) => {
      for (const args of [
        ["issue", "delete", "SJ-400", "--expected-revision", "3"],
        ["issue", "comment", "delete", "comment-uuid-1"],
        ["view", "delete", "view-uuid-1"],
        ["api", "issues.delete", "--mutation", "--input-json", "{}"],
      ] as const) {
        const res = await classifyTrackerCliArgs(args, { workspaceDir });
        expect(res.ok).toBe(true);
        if (!res.ok || !res.needsApproval) {
          throw new Error("Expected delete gate");
        }
        expect(res.descriptor.scopeKey).toBe("tracker:SJ:delete");
        expect(res.descriptor.details["allowTimedGrant"]).toBe(false);
      }
    }));

  test("blocks spoofed actor/url flags and file paths outside workspace/tmp", () =>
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
      expect(spoofed.ok).toBe(false);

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
      expect(escapeDesc.ok).toBe(false);

      const escapeAttach = await classifyTrackerCliArgs(
        ["issue", "attach", "AI-1", "/etc/hosts"],
        { workspaceDir },
      );
      expect(escapeAttach.ok).toBe(false);
    }));
});

describe("ApprovalBroker timed 10m grants & Tracker SJ gating", () => {
  test("approve_10m allows burst SJ writes, deletes stay single-use, heartbeats fail fast", () =>
    withWorkDir(async (irisHome) => {
      const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
      await ensureIrisDirectories(config);
      const store = new FileSqliteSessionStore(config);
      await store.initialize();

      let executedCount = 0;
      let autonomous = false;
      const broker = new ApprovalBroker({
        config,
        store,
        isAutonomousCall: () => autonomous,
        executeHostCli: async (req) => {
          executedCount += 1;
          return {
            ok: true,
            exitCode: 0,
            stdout: `executed ${req.args.join(" ")}\n`,
            stderr: "",
          };
        },
      });

      try {
        autonomous = true;
        const hbBlocked = await broker.handleBrokerRequest({
          action: "host_cli",
          sessionId: "home",
          idempotencyKey: "k-hb",
          tool: "tracker",
          args: [
            "issue",
            "create",
            "--team",
            "SJ",
            "--title",
            "Heartbeat write",
          ],
        });
        expect(hbBlocked.ok).toBe(false);
        expect(hbBlocked.error).toContain("autonomous heartbeat");
        expect(executedCount).toBe(0);

        autonomous = false;
        const firstPromise = broker.handleBrokerRequest({
          action: "host_cli",
          sessionId: "home",
          idempotencyKey: "k-1",
          tool: "tracker",
          args: [
            "issue",
            "create",
            "--team",
            "SJ",
            "--title",
            "First SJ issue",
          ],
        });

        const pending = await waitForPendingApprovals(broker);
        expect(pending).toHaveLength(1);
        const firstApproval = pending[0];
        expect(firstApproval?.kind).toBe("tracker_write");
        await broker.resolveApproval(firstApproval?.id ?? "", "approve_10m");

        const firstRes = await firstPromise;
        expect(firstRes.ok).toBe(true);
        expect(firstRes.decision).toBe("approve_10m");
        expect(executedCount).toBe(1);

        const secondRes = await broker.handleBrokerRequest({
          action: "host_cli",
          sessionId: "home",
          idempotencyKey: "k-2",
          tool: "tracker",
          args: [
            "issue",
            "create",
            "--team",
            "SJ",
            "--title",
            "Second SJ issue",
          ],
        });
        expect(secondRes.ok).toBe(true);
        expect(secondRes.decision).toBe("approve_10m");
        expect(executedCount).toBe(2);

        const rules = store.approvals.listPolicyRules();
        expect(rules).toHaveLength(1);
        expect(rules[0]?.expiresAt).toBeDefined();
        const futureIso = new Date(Date.now() + 11 * 60 * 1000).toISOString();
        expect(
          store.approvals.findPolicyRule(
            "tracker_write",
            "tracker:SJ",
            "home",
            futureIso,
          ),
        ).toBeNull();
        expect(store.approvals.listPolicyRules(futureIso)).toHaveLength(0);

        const delPromise = broker.handleBrokerRequest({
          action: "host_cli",
          sessionId: "home",
          idempotencyKey: "k-del",
          tool: "tracker",
          args: ["issue", "delete", "SJ-50", "--expected-revision", "1"],
        });
        const delPending = await waitForPendingApprovals(broker);
        expect(delPending).toHaveLength(1);
        await broker.resolveApproval(delPending[0]?.id ?? "", "approve_10m");
        const delRes = await delPromise;
        expect(delRes.ok).toBe(true);
        expect(store.approvals.listPolicyRules()).toHaveLength(0);
      } finally {
        store.close();
      }
    }));
});
