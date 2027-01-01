import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TRPCError } from "@trpc/server";
import { describe, expect, test, vi } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import {
  readHeartbeatHistory,
  runHeartbeatTick,
} from "#src/brain/heartbeat.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";
import {
  BRAIN_DOC_NAMES,
  listBrainDocs,
  readBrainSkill,
  restoreBrainDoc,
  saveBrainDoc,
} from "#src/brain/files/brain-files.ts";
import { createBrainRouter } from "#src/server/router-brain.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const createTempHome = useTempDirFactory("iris-brain-test-");

const EMPTY_EXEC = {
  stdout: "",
  stderr: "",
  exitCode: 0,
  durationMs: 0,
  timedOut: false,
} as const;

const NOOP_TARGET: ExecutionTarget = {
  id: "brain-test-noop",
  exec: () => Promise.resolve(EMPTY_EXEC),
  execArgv: () => Promise.resolve(EMPTY_EXEC),
};

async function createDaemonHarness() {
  const irisHome = await createTempHome();
  const { config, store } = await createFixtureStore(irisHome);
  const broker = new ApprovalBroker({ config, store });
  const runner = new FreeHandGatewayRunner({
    config,
    store,
    target: NOOP_TARGET,
  });
  const caller = irisTrpc.createCallerFactory(createBrainRouter())({
    config,
    store,
    runner,
    broker,
  });
  return { irisHome, config, store, runner, caller };
}

describe("brain documents (list, save, restore)", () => {
  test("listBrainDocs returns all 4 canonical docs with byte counts and timestamps", async () => {
    const irisHome = await createTempHome();
    await writeFile(
      path.join(irisHome, "MEMORY.md"),
      "# Memory — v1\n",
      "utf8",
    );
    await writeFile(path.join(irisHome, "SOUL.md"), "# Soul\n", "utf8");

    const docs = await listBrainDocs(irisHome);
    expect(docs.map((doc) => doc.name)).toEqual([...BRAIN_DOC_NAMES]);

    const memory = docs.find((doc) => doc.name === "MEMORY.md");
    expect(memory?.content).toBe("# Memory — v1\n");
    expect(memory?.bytes).toBe(Buffer.byteLength("# Memory — v1\n", "utf8"));
    expect(memory?.updatedAt).not.toBeNull();
    expect(memory?.hasBackup).toBe(false);
    expect(memory?.backupUpdatedAt).toBeNull();

    const prefs = docs.find((doc) => doc.name === "PROACTIVE_PREFERENCES.md");
    expect(prefs?.content).toBe("");
    expect(prefs?.bytes).toBe(0);
    expect(prefs?.updatedAt).toBeNull();
    expect(prefs?.hasBackup).toBe(false);
  });

  test("saveBrainDoc creates .last_good atomically on overwrite and restoreBrainDoc restores it", async () => {
    const irisHome = await createTempHome();

    const created = await saveBrainDoc(
      irisHome,
      "PROACTIVE_PREFERENCES.md",
      "# Preferences v1\n",
    );
    expect(created.content).toBe("# Preferences v1\n");
    expect(created.hasBackup).toBe(false);
    expect(created.backupUpdatedAt).toBeNull();

    const updated = await saveBrainDoc(
      irisHome,
      "PROACTIVE_PREFERENCES.md",
      "# Preferences v2\n",
    );
    expect(updated.content).toBe("# Preferences v2\n");
    expect(updated.hasBackup).toBe(true);
    expect(updated.backupUpdatedAt).not.toBeNull();

    const backupText = await readFile(
      path.join(irisHome, "PROACTIVE_PREFERENCES.md.last_good"),
      "utf8",
    );
    expect(backupText).toBe("# Preferences v1\n");

    const files = await readdir(irisHome);
    expect(files.some((name) => name.includes(".tmp."))).toBe(false);

    const restored = await restoreBrainDoc(
      irisHome,
      "PROACTIVE_PREFERENCES.md",
    );
    expect(restored.content).toBe("# Preferences v1\n");
    expect(restored.hasBackup).toBe(true);
    expect(
      await readFile(path.join(irisHome, "PROACTIVE_PREFERENCES.md"), "utf8"),
    ).toBe("# Preferences v1\n");
  });

  test("restoreBrainDoc throws NOT_FOUND when no .last_good backup exists", async () => {
    const irisHome = await createTempHome();
    await writeFile(path.join(irisHome, "SOUL.md"), "# Soul\n", "utf8");

    await expect(restoreBrainDoc(irisHome, "SOUL.md")).rejects.toMatchObject({
      code: "NOT_FOUND",
    } satisfies Partial<TRPCError>);
  });

  test("createBrainRouter exposes listDocs, saveDoc, restoreDoc, and readSkill", async () => {
    const { irisHome, store, caller } = await createDaemonHarness();
    try {
      await mkdir(path.join(irisHome, "skills"), { recursive: true });
      await writeFile(
        path.join(irisHome, "skills", "triage.md"),
        "# Triage\n",
        "utf8",
      );

      const initial = await caller.listDocs();
      expect(initial.docs).toHaveLength(4);

      const saved = await caller.saveDoc({
        name: "MEMORY.md",
        content: "# Updated Memory\n",
      });
      expect(saved.content).toBe("# Updated Memory\n");
      expect(saved.hasBackup).toBe(true);

      const restored = await caller.restoreDoc({ name: "MEMORY.md" });
      expect(restored.content).toContain("# MEMORY.md");

      const skill = await caller.readSkill({ filename: "triage.md" });
      expect(skill.filename).toBe("triage.md");
      expect(skill.content).toBe("# Triage\n");
      expect(skill.updatedAt).not.toBeNull();
    } finally {
      store.close();
    }
  });
});

describe("readBrainSkill security & validation", () => {
  test("reads a valid skill markdown file inside skills/", async () => {
    const irisHome = await createTempHome();
    const skillsDir = path.join(irisHome, "skills");
    await mkdir(skillsDir, { recursive: true });
    await writeFile(
      path.join(skillsDir, "heartbeat-triage.md"),
      "# Heartbeat Triage\n\nCheck inbox.\n",
      "utf8",
    );

    const skill = await readBrainSkill(irisHome, "heartbeat-triage.md");
    expect(skill.filename).toBe("heartbeat-triage.md");
    expect(skill.content).toBe("# Heartbeat Triage\n\nCheck inbox.\n");
    expect(skill.updatedAt).not.toBeNull();
  });

  test("rejects traversal, path separators, and non-.md filenames with BAD_REQUEST", async () => {
    const irisHome = await createTempHome();
    await mkdir(path.join(irisHome, "skills"), { recursive: true });
    await writeFile(path.join(irisHome, "SOUL.md"), "# Secret\n", "utf8");
    await writeFile(
      path.join(irisHome, "skills", "notes.txt"),
      "not markdown",
      "utf8",
    );

    for (const bad of [
      "../SOUL.md",
      "nested/skill.md",
      String.raw`nested\skill.md`,
      "notes.txt",
      "..md",
    ]) {
      await expect(readBrainSkill(irisHome, bad)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      } satisfies Partial<TRPCError>);
    }
  });

  test("rejects symlinks escaping ~/.iris/skills/", async () => {
    const irisHome = await createTempHome();
    const skillsDir = path.join(irisHome, "skills");
    await mkdir(skillsDir, { recursive: true });
    const outsidePath = path.join(irisHome, "SOUL.md");
    await writeFile(outsidePath, "# Escaped Soul\n", "utf8");
    await symlink(outsidePath, path.join(skillsDir, "escape.md"));

    await expect(readBrainSkill(irisHome, "escape.md")).rejects.toMatchObject({
      code: "FORBIDDEN",
    } satisfies Partial<TRPCError>);
  });

  test("throws NOT_FOUND when skill file does not exist", async () => {
    const irisHome = await createTempHome();
    await mkdir(path.join(irisHome, "skills"), { recursive: true });

    await expect(readBrainSkill(irisHome, "missing.md")).rejects.toMatchObject({
      code: "NOT_FOUND",
    } satisfies Partial<TRPCError>);
  });

  test("falls back to ~/.iris/app/skills/ when missing locally, prefers local override, and blocks builtin symlink escapes", async () => {
    const irisHome = await createTempHome();
    const builtinDir = path.join(irisHome, "app", "skills");
    await mkdir(builtinDir, { recursive: true });
    await writeFile(
      path.join(builtinDir, "research-mode.md"),
      "# Builtin Research\n",
      "utf8",
    );

    // Works even when local skills/ directory does not exist.
    const builtin = await readBrainSkill(irisHome, "research-mode.md");
    expect(builtin.filename).toBe("research-mode.md");
    expect(builtin.content).toBe("# Builtin Research\n");

    // Local override takes precedence over builtin.
    const localDir = path.join(irisHome, "skills");
    await mkdir(localDir, { recursive: true });
    await writeFile(
      path.join(localDir, "research-mode.md"),
      "# Local Research\n",
      "utf8",
    );
    const local = await readBrainSkill(irisHome, "research-mode.md");
    expect(local.content).toBe("# Local Research\n");

    // Symlink escaping ~/.iris/app/skills/ is still rejected with FORBIDDEN.
    const outsidePath = path.join(irisHome, "SOUL.md");
    await writeFile(outsidePath, "# Outside\n", "utf8");
    await symlink(outsidePath, path.join(builtinDir, "escape-builtin.md"));
    await expect(
      readBrainSkill(irisHome, "escape-builtin.md"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    } satisfies Partial<TRPCError>);

    // Symlink escaping ~/.iris/skills/ is rejected with FORBIDDEN even if builtin exists.
    await writeFile(
      path.join(builtinDir, "shadowed-escape.md"),
      "# Valid Builtin\n",
      "utf8",
    );
    await symlink(outsidePath, path.join(localDir, "shadowed-escape.md"));
    await expect(
      readBrainSkill(irisHome, "shadowed-escape.md"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    } satisfies Partial<TRPCError>);
  });
});

describe("heartbeat history ring buffer", () => {
  test("records every tick outcome and ignores malformed JSONL lines", async () => {
    const { config, store, runner } = await createDaemonHarness();
    try {
      await runHeartbeatTick({
        config,
        store,
        runner,
        force: false,
        trigger: "scheduled",
        now: new Date("2026-01-15T15:00:00Z"),
      });

      const midday = new Date("2026-01-15T20:00:00Z");
      await runHeartbeatTick({
        config,
        store,
        runner,
        force: false,
        trigger: "scheduled",
        now: midday,
      });
      await runHeartbeatTick({
        config,
        store,
        runner,
        force: false,
        trigger: "scheduled",
        now: new Date("2026-01-15T20:30:00Z"),
      });

      vi.spyOn(runner, "runDelegated").mockResolvedValueOnce({
        ok: false,
        text: "",
        modelId: "fixture-model",
        steps: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: "gateway timeout",
      });
      await runHeartbeatTick({
        config,
        store,
        runner,
        force: true,
        trigger: "manual",
        now: new Date("2026-01-15T21:00:00Z"),
      });

      await writeFile(
        path.join(config.irisHome, "HEARTBEAT.md"),
        "FIXTURE_NOTIFY: alert now\n",
        "utf8",
      );
      const notified = await runHeartbeatTick({
        config,
        store,
        runner,
        force: true,
        trigger: "manual",
        now: new Date("2026-01-15T21:30:00Z"),
      });

      const historyFile = path.join(config.runDir, "heartbeat-history.jsonl");
      const rawBefore = await readFile(historyFile, "utf8");
      await writeFile(
        historyFile,
        `not-valid-json\n{"outcome":"bad"}\n${rawBefore}`,
        "utf8",
      );

      const history = await readHeartbeatHistory(config, 20);
      expect(history.map((entry) => entry.outcome)).toEqual([
        "notified",
        "error",
        "unchanged",
        "silent",
        "quiet_hours",
      ]);
      expect(history[0]?.trigger).toBe("manual");
      expect(history[0]?.messageId).toBe(notified.messageId);
      expect(history[1]?.summary).toBe("gateway timeout");
    } finally {
      store.close();
    }
  });

  test("caps heartbeat-history.jsonl at the latest 100 entries returned newest-first", async () => {
    const { config, store, runner } = await createDaemonHarness();
    try {
      const baseMs = Date.parse("2026-01-15T08:00:00Z"); // 00:00 PST (quiet hours)
      const totalTicks = 112;
      for (let i = 0; i < totalTicks; i += 1) {
        await runHeartbeatTick({
          config,
          store,
          runner,
          force: false,
          trigger: "scheduled",
          now: new Date(baseMs + i * 1000),
        });
      }

      const raw = await readFile(
        path.join(config.runDir, "heartbeat-history.jsonl"),
        "utf8",
      );
      const persistedLines = raw.trim().split("\n");
      expect(persistedLines).toHaveLength(100);

      const all = await readHeartbeatHistory(config, 150);
      expect(all).toHaveLength(100);
      expect(all[0]?.timestamp).toBe(
        new Date(baseMs + (totalTicks - 1) * 1000).toISOString(),
      );
      expect(all[99]?.timestamp).toBe(
        new Date(baseMs + (totalTicks - 100) * 1000).toISOString(),
      );

      const defaultSlice = await readHeartbeatHistory(config);
      expect(defaultSlice).toHaveLength(50);
      expect(defaultSlice[0]?.timestamp).toBe(all[0]?.timestamp);
    } finally {
      store.close();
    }
  });
});
