import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import { describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { buildIrisSystemPrompt } from "#src/brain/prompt-builder.ts";
import {
  buildResearchModeDirective,
  RESEARCH_TIER_CONFIG,
  resolveTurnMaxSteps,
  writeWorkerOutFile,
} from "#src/brain/research/research-config.ts";
import {
  countStepSources,
  deriveWorkerLabel,
} from "#src/brain/research/worker-lifecycle.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { ExecutionTarget } from "#src/node/seatbelt-target.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { ScratchPathError } from "#src/store/scratch-files.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-research-");

const NOOP_TARGET: ExecutionTarget = {
  id: "research-test-noop",
  exec: () =>
    Promise.resolve({
      stdout: "",
      stderr: "",
      exitCode: 0,
      durationMs: 0,
      timedOut: false,
    }),
  execArgv: () =>
    Promise.resolve({
      stdout: "",
      stderr: "",
      exitCode: 0,
      durationMs: 0,
      timedOut: false,
    }),
};

const createResearchTestCaller =
  irisTrpc.createCallerFactory(createIrisRouter());

async function withFixtureDaemon<T>(
  run: (ctx: {
    readonly config: IrisDaemonConfig;
    readonly store: FileSqliteSessionStore;
    readonly runner: FreeHandGatewayRunner;
    readonly caller: ReturnType<typeof createResearchTestCaller>;
  }) => Promise<T>,
): Promise<T> {
  const { config, store } = await createFixtureStore(
    await makeTempDir("iris-research-home-"),
  );
  try {
    const runner = new FreeHandGatewayRunner({
      config,
      store,
      target: NOOP_TARGET,
    });
    const caller = createResearchTestCaller({
      config,
      store,
      runner,
      broker: new ApprovalBroker({ config, store }),
    });
    return await run({ config, store, runner, caller });
  } finally {
    store.close();
  }
}

describe("research-config tiers and directives", () => {
  test("resolveTurnMaxSteps scales step budgets per research tier", () => {
    expect(resolveTurnMaxSteps(20, "off")).toBe(20);
    expect(resolveTurnMaxSteps(20, "quick")).toBe(30);
    expect(resolveTurnMaxSteps(20, "standard")).toBe(65);
    expect(resolveTurnMaxSteps(20, "deep")).toBe(120);

    // Higher configured baseMaxSteps is preserved
    expect(resolveTurnMaxSteps(200, "off")).toBe(200);
    expect(resolveTurnMaxSteps(200, "quick")).toBe(200);
    expect(resolveTurnMaxSteps(200, "standard")).toBe(200);
    expect(resolveTurnMaxSteps(200, "deep")).toBe(200);

    expect(RESEARCH_TIER_CONFIG.quick.workerMaxSteps).toBe(8);
    expect(RESEARCH_TIER_CONFIG.standard.workerMaxSteps).toBe(12);
    expect(RESEARCH_TIER_CONFIG.deep.workerMaxSteps).toBe(18);
  });

  test("worker lifecycle helpers derive concise labels and count step sources", () => {
    expect(deriveWorkerLabel("  Official Docs  ", "ignored prompt")).toBe(
      "Official Docs",
    );
    expect(deriveWorkerLabel(undefined, "  hello\n   world  ")).toBe(
      "hello world",
    );
    expect(deriveWorkerLabel(undefined, "x".repeat(100))).toHaveLength(72);

    expect(
      countStepSources({
        sources: [{ id: "1" }, { id: "2" }, { id: "3" }],
        toolCalls: [{ toolName: "web_search" }],
      }),
    ).toBe(3);
    expect(
      countStepSources({
        sources: [],
        toolCalls: [
          { toolName: "web_search" },
          { toolName: "web_fetch" },
          { toolName: "bash" },
        ],
      }),
    ).toBe(2);
  });

  test("buildResearchModeDirective returns empty string when off and rich guidance per active tier", () => {
    expect(buildResearchModeDirective("off")).toBe("");

    const quick = buildResearchModeDirective("quick");
    expect(quick).toContain("Active Research Mode: Quick");
    expect(quick).toContain("1–2 parallel workers");
    expect(quick).toContain("--max-steps 8");
    expect(quick).toContain("awaitApproval: false");
    expect(quick).toContain("~/.iris/app/skills/research-mode.md");
    expect(quick).toContain("~/.iris/skills/research-mode.md");
    expect(quick).toContain("Citation Verification Pass");

    const standard = buildResearchModeDirective("standard");
    expect(standard).toContain("Active Research Mode: Standard");
    expect(standard).toContain("3–5 parallel workers");
    expect(standard).toContain("--max-steps 12");
    expect(standard).toContain("awaitApproval: true");

    const deep = buildResearchModeDirective("deep");
    expect(deep).toContain("Active Research Mode: Deep");
    expect(deep).toContain("5–8 parallel workers");
    expect(deep).toContain("--max-steps 18");
    expect(deep).toContain("awaitApproval: true");
    expect(deep).toContain("$IRIS_SCRATCH/research/report.md");
    expect(deep).toContain("attach_file");
  });

  test("buildIrisSystemPrompt includes research directive only when active and lists research-mode.md", () =>
    withFixtureDaemon(async ({ config, store }) => {
      const home = store.getSession("home");
      if (home === null) throw new Error("Missing home session");

      const builtinSkillsDir = path.join(config.irisHome, "app", "skills");
      await mkdir(builtinSkillsDir, { recursive: true });
      await writeFile(
        path.join(builtinSkillsDir, "research-mode.md"),
        "# FreeHand Research Mode Playbook\n\nMulti-source investigation workflow.\n",
        "utf8",
      );

      const offPrompt = await buildIrisSystemPrompt({
        config,
        store,
        session: home,
        contextPath: "/tmp/context.json",
      });
      expect(offPrompt).toContain("~/.iris/app/skills/research-mode.md");
      expect(offPrompt).toContain("--out-file");
      expect(offPrompt).toContain("--max-steps 1..25");
      expect(offPrompt).not.toContain("### Active Research Mode:");

      const deepPrompt = await buildIrisSystemPrompt({
        config,
        store,
        session: { ...home, researchMode: "deep" },
        contextPath: "/tmp/context.json",
      });
      expect(deepPrompt).toContain("### Active Research Mode: Deep");
    }));
});

describe("writeWorkerOutFile path jailing", () => {
  test("creates nested subdirectories inside scratch/ and writes UTF-8 atomically", async () => {
    const sessionDir = await makeTempDir("iris-research-session-");
    const content = "# Finding A\n\nVerified data — 42% improvement.\n";

    const result = await writeWorkerOutFile(
      sessionDir,
      "research/findings/a.md",
      content,
    );
    expect(result).toEqual({
      relativePath: "research/findings/a.md",
      bytesWritten: Buffer.byteLength(content, "utf8"),
    });

    const findingsDir = path.join(
      sessionDir,
      "scratch",
      "research",
      "findings",
    );
    expect(await readFile(path.join(findingsDir, "a.md"), "utf8")).toBe(
      content,
    );
    const dirEntries = await readdir(findingsDir);
    expect(dirEntries).toEqual(["a.md"]);
  });

  test("rejects traversal, absolute paths, NUL bytes, backslashes, and trailing slashes", async () => {
    const sessionDir = await makeTempDir("iris-research-badpath-");
    for (const bad of [
      "../escape.md",
      "research/../../escape.md",
      "/abs.md",
      "bad\0name.md",
      String.raw`research\escape.md`,
      "research/findings/",
      "",
      ".",
      "..",
    ]) {
      await expect(
        writeWorkerOutFile(sessionDir, bad, "nope"),
      ).rejects.toBeInstanceOf(ScratchPathError);
    }
  });

  test("rejects symlink directory, symlink file, and dangling symlink escapes", async () => {
    const sessionDir = await makeTempDir("iris-research-sym-session-");
    const outsideDir = await makeTempDir("iris-research-sym-outside-");
    const scratchDir = path.join(sessionDir, "scratch");
    await mkdir(scratchDir, { recursive: true });

    const outsideTarget = path.join(outsideDir, "existing.md");
    await writeFile(outsideTarget, "original-outside", "utf8");
    await symlink(outsideDir, path.join(scratchDir, "linked-dir"));
    await symlink(outsideTarget, path.join(scratchDir, "linked-file.md"));
    await symlink(
      path.join(outsideDir, "dangling.md"),
      path.join(scratchDir, "dangling.md"),
    );

    await expect(
      writeWorkerOutFile(sessionDir, "linked-dir/pwn.md", "escaped"),
    ).rejects.toBeInstanceOf(ScratchPathError);
    await expect(
      writeWorkerOutFile(sessionDir, "linked-file.md", "overwritten"),
    ).rejects.toBeInstanceOf(ScratchPathError);
    await expect(
      writeWorkerOutFile(sessionDir, "dangling.md", "created-outside"),
    ).rejects.toBeInstanceOf(ScratchPathError);

    expect(await readFile(outsideTarget, "utf8")).toBe("original-outside");
    expect(await Bun.file(path.join(outsideDir, "pwn.md")).exists()).toBe(
      false,
    );
    expect(await Bun.file(path.join(outsideDir, "dangling.md")).exists()).toBe(
      false,
    );
  });
});

describe("runDelegated research worker streaming and session preferences", () => {
  test("emits running -> done research_worker_updated events, writes scratch file, and returns compact summary", () =>
    withFixtureDaemon(async ({ store, runner, caller }) => {
      const seenWorkerEvents: Extract<
        StreamEvent,
        { type: "research_worker_updated" }
      >[] = [];
      const unsubscribe = store.subscribe("home", (event) => {
        if (event.type === "research_worker_updated") {
          seenWorkerEvents.push(event);
        }
      });

      const longPrompt = `${"Primary specs analysis ".repeat(40)}end`;
      const outcome = await runner.runDelegated({
        sessionId: "home",
        prompt: longPrompt,
        maxSteps: 12,
        depth: 0,
        label: "Primary specs",
        outFile: "research/findings/specs.md",
      });
      unsubscribe();

      expect(outcome.ok).toBe(true);
      expect(outcome.steps).toBe(1);
      expect(seenWorkerEvents).toHaveLength(2);
      const [runningEvt, doneEvt] = seenWorkerEvents;
      expect(runningEvt?.worker.status).toBe("running");
      expect(runningEvt?.worker.label).toBe("Primary specs");
      expect(runningEvt?.worker.outFile).toBe("research/findings/specs.md");
      expect(runningEvt?.worker.id).toMatch(/^rw-/u);
      expect(runningEvt?.worker.finishedAt).toBeUndefined();

      expect(doneEvt?.worker.id).toBe(runningEvt?.worker.id);
      expect(doneEvt?.worker.status).toBe("done");
      expect(doneEvt?.worker.steps).toBe(1);
      expect(doneEvt?.worker.inputTokens).toBe(10);
      expect(doneEvt?.worker.outputTokens).toBe(10);
      expect(doneEvt?.worker.finishedAt).toBeDefined();

      const writtenPath = path.join(
        store.getSessionDir("home"),
        "scratch",
        "research",
        "findings",
        "specs.md",
      );
      const fileContent = await readFile(writtenPath, "utf8");
      expect(fileContent).toBe(`[fixture delegate depth=1]: ${longPrompt}`);
      expect(outcome.text).toBe(
        `Wrote ${String(Buffer.byteLength(fileContent, "utf8"))} bytes (0 sources) to scratch/research/findings/specs.md\n\n${fileContent.slice(0, 600)}`,
      );

      const snapshot = await caller.sessions.get({ sessionId: "home" });
      expect(snapshot.researchWorkers).toHaveLength(1);
      expect(snapshot.researchWorkers[0]?.id).toBe(doneEvt?.worker.id);
      expect(snapshot.researchWorkers[0]?.status).toBe("done");
    }));

  test("rejects escaping --out-file immediately without emitting worker events", () =>
    withFixtureDaemon(async ({ store, runner }) => {
      const events: StreamEvent[] = [];
      const unsubscribe = store.subscribe("home", (event) => {
        events.push(event);
      });

      const outcome = await runner.runDelegated({
        sessionId: "home",
        prompt: "attempt escape",
        maxSteps: 5,
        depth: 0,
        label: "Bad worker",
        outFile: "../escape.md",
      });
      unsubscribe();

      expect(outcome.ok).toBe(false);
      expect(outcome.error).toContain("outside scratch");
      expect(events).toHaveLength(0);
    }));

  test("persists researchMode via sessions.setPreferences and suppresses worker events on heartbeats", () =>
    withFixtureDaemon(async ({ store, runner, caller }) => {
      const updated = await caller.sessions.setPreferences({
        sessionId: "home",
        researchMode: "deep",
      });
      expect(updated.researchMode).toBe("deep");
      expect(store.getSession("home")?.researchMode).toBe("deep");

      const workerEvents: StreamEvent[] = [];
      const unsubscribe = store.subscribe("home", (event) => {
        if (event.type === "research_worker_updated") workerEvents.push(event);
      });
      const hb = await runner.runDelegated({
        sessionId: "home",
        prompt: "silent heartbeat",
        maxSteps: 3,
        depth: 1,
        workload: "iris.heartbeat",
      });
      unsubscribe();

      expect(hb.ok).toBe(true);
      expect(workerEvents).toHaveLength(0);
    }));
});
