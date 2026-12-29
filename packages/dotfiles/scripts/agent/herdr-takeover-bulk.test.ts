import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  discoverLocalSessionArtifacts,
  extractClaudePlanPaths,
} from "../../bin/takeover/artifacts.ts";
import { resolveCarryOver } from "../../bin/takeover/carry-over.ts";
import {
  parseBulkRequest,
  takeOverSessionsBulk,
} from "../../bin/takeover/bulk.ts";
import {
  ensureTrustedWorkspace,
  isTrustedRepoWorkspace,
} from "../../dot_local/share/agy-trust-workspace.ts";
import { takeOverSession } from "../../bin/herdr_takeover_core.ts";
import {
  parseRequest,
  type ExecResult,
  type MachineEnv,
  type Request,
  type Runtime,
} from "../../bin/takeover/request.ts";

const base: Request = parseRequest(
  JSON.stringify({
    terminal: "t7",
    space: "sp1",
    tab: "tb2",
    tabIndex: 2,
    pane: "p4",
    splitTab: false,
    cwd: "/repo",
    provider: "codex",
    spaceTabCount: 2,
    agentArgs: [],
    safe: false,
    launcher: "wrapper",
  }),
);

const okOut = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string, code = 1): ExecResult => ({
  code,
  stdout: "",
  stderr,
});

function makeRuntime(overrides: Partial<Runtime> = {}) {
  const newTabs: Record<string, unknown>[] = [];
  const closeTabs: Record<string, unknown>[] = [];
  const envs = new Map<string | null, MachineEnv>([
    [null, { home: "/Users/jerred", windows: false }],
    ["karpathy", { home: "/Users/jerred", windows: false }],
    ["desktop", { home: "C:/Users/Jerred", windows: true }],
  ]);
  const runtime: Runtime = {
    git: () => Promise.resolve(fail("unused", 128)),
    machineEnv: (m) =>
      Promise.resolve(envs.get(m) ?? { home: "/Users/jerred", windows: false }),
    dirExists: () => Promise.resolve(true),
    readHandoff: () => Promise.resolve(""),
    writeTargetHandoff: () => Promise.resolve("/tmp/handoff.md"),
    listSpaces: () => Promise.resolve([]),
    newSpace: () => Promise.resolve({ space: "sp", tab: "tb", terminal: "t" }),
    selectSpace: () => Promise.resolve(),
    closeSpace: () => Promise.resolve(),
    newTab(args) {
      newTabs.push(args);
      return Promise.resolve({ tab: "tb-new", terminal: "t-new" });
    },
    moveTab: () => Promise.resolve(),
    closeTab(args) {
      closeTabs.push(args);
      return Promise.resolve();
    },
    splitPane: () => Promise.resolve("t-split"),
    closePane: () => Promise.resolve(),
    hc: () => Promise.resolve(okOut("terminal output")),
    ...overrides,
  };
  return { runtime, newTabs, closeTabs };
}

test("parseBulkRequest validates bulk payloads and staggerMs", () => {
  const valid = parseBulkRequest(
    JSON.stringify({
      kind: "bulk",
      staggerMs: 3000,
      requests: [{ ...base, launcher: "auto", focus: false }],
    }),
  );
  expect(valid.kind).toBe("bulk");
  expect(valid.staggerMs).toBe(3000);
  expect(valid.requests).toHaveLength(1);
  expect(valid.requests[0]?.launcher).toBe("auto");
  expect(valid.requests[0]?.focus).toBe(false);

  expect(() =>
    parseBulkRequest(JSON.stringify({ kind: "single", requests: [base] })),
  ).toThrow(/BulkRequest kind/);
  expect(() =>
    parseBulkRequest(JSON.stringify({ kind: "bulk", requests: [] })),
  ).toThrow(/non-empty array/);
  expect(() =>
    parseBulkRequest(
      JSON.stringify({ kind: "bulk", staggerMs: -1, requests: [base] }),
    ),
  ).toThrow(/staggerMs/);
});

test("takeOverSessionsBulk runs serially with focus:false, resolves auto launcher, and isolates failures", async () => {
  const order: string[] = [];
  const { runtime, newTabs, closeTabs } = makeRuntime({
    hc(args) {
      const target = args.at(-1) ?? "";
      order.push(`read:${target}`);
      if (target === "t2") return Promise.resolve(fail("terminal exited"));
      return Promise.resolve(okOut(`screen for ${target}`));
    },
    newTab(args) {
      order.push(`newTab:${String(args["space"])}`);
      newTabs.push(args);
      return Promise.resolve({
        tab: `new-${String(args["space"])}`,
        terminal: `term-${String(args["space"])}`,
      });
    },
    closeTab(args) {
      order.push(`closeTab:${String(args["id"])}`);
      closeTabs.push(args);
      return Promise.resolve();
    },
  });

  const bulk = parseBulkRequest(
    JSON.stringify({
      kind: "bulk",
      requests: [
        {
          ...base,
          terminal: "t1",
          space: "sp1",
          tab: "tb1",
          provider: "antigravity",
          launcher: "auto",
          focus: false,
        },
        {
          ...base,
          terminal: "t2",
          space: "sp2",
          tab: "tb2",
          provider: "antigravity",
          launcher: "auto",
          focus: false,
        },
        {
          ...base,
          terminal: "desktop/t3",
          space: "sp3",
          tab: "tb3",
          provider: "antigravity",
          machine: "desktop",
          targetMachine: "desktop",
          launcher: "auto",
          focus: false,
        },
      ],
    }),
  );

  const outcome = await takeOverSessionsBulk(bulk, runtime);
  expect(outcome.total).toBe(3);
  expect(outcome.succeeded).toBe(2);
  expect(outcome.failed).toBe(1);
  expect(outcome.results[1]?.error).toContain("terminal exited");
  expect(order).toEqual([
    "read:t1",
    "newTab:sp1",
    "closeTab:tb1",
    "read:t2",
    "read:desktop/t3",
    "newTab:sp3",
    "closeTab:tb3",
  ]);
  expect(newTabs[0]?.["focus"]).toBe(false);
  expect(newTabs[1]?.["focus"]).toBe(false);
  expect(newTabs[0]?.["argv"]).toEqual(expect.arrayContaining(["agy", "-i"]));
  expect(newTabs[1]?.["argv"]).toEqual(expect.arrayContaining(["agy", "-i"]));
});

test("takeOverSessionsBulk staggers only between successful launches and caches machineEnv per host", async () => {
  const sleeps: number[] = [];
  const envCalls: (string | null)[] = [];
  const { runtime } = makeRuntime({
    machineEnv(machine) {
      envCalls.push(machine);
      return Promise.resolve({ home: "/Users/jerred", windows: false });
    },
    hc(args) {
      const target = args.at(-1) ?? "";
      if (target === "karpathy/t2") return Promise.resolve(fail("exited"));
      return Promise.resolve(okOut(`screen ${target}`));
    },
  });

  const bulk = parseBulkRequest(
    JSON.stringify({
      kind: "bulk",
      staggerMs: 3000,
      requests: [
        {
          ...base,
          terminal: "karpathy/t1",
          machine: "karpathy",
          targetMachine: "karpathy",
          provider: "antigravity",
          launcher: "auto",
          focus: false,
        },
        {
          ...base,
          terminal: "karpathy/t2",
          machine: "karpathy",
          targetMachine: "karpathy",
          provider: "antigravity",
          launcher: "auto",
          focus: false,
        },
        {
          ...base,
          terminal: "karpathy/t3",
          machine: "karpathy",
          targetMachine: "karpathy",
          provider: "antigravity",
          launcher: "auto",
          focus: false,
        },
      ],
    }),
  );

  const outcome = await takeOverSessionsBulk(bulk, runtime, undefined, {
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  expect(outcome.succeeded).toBe(2);
  expect(outcome.failed).toBe(1);
  expect(sleeps).toEqual([3000]);
  expect(envCalls).toEqual(["karpathy"]);
});

test("fallback handoff captures 500 lines, includes metadata/recovery steps, and honors waitForConfirmation", async () => {
  const hcArgs: string[][] = [];
  const prompts: string[] = [];
  const { runtime } = makeRuntime({
    hc(args) {
      hcArgs.push(args);
      return Promise.resolve(okOut("line 1\nClaude hit usage limit"));
    },
    newTab(args) {
      const argv = Array.isArray(args["argv"]) ? args["argv"] : [];
      const iIdx = argv.indexOf("-i");
      if (iIdx !== -1 && typeof argv[iIdx + 1] === "string") {
        prompts.push(argv[iIdx + 1]);
      }
      return Promise.resolve({ tab: "tb-new", terminal: "t-new" });
    },
  });

  await takeOverSession(
    {
      ...base,
      provider: "antigravity",
      sessionTitle: "Review merge service",
      sourceProvider: "Claude Code",
      sourceStatus: "blocked",
      waitForConfirmation: false,
    },
    runtime,
  );
  expect(hcArgs[0]).toEqual(["read", "--lines", "500", "t7"]);
  expect(prompts[0]).toContain("Session: Review merge service");
  expect(prompts[0]).toContain("Previous agent: Claude Code (blocked)");
  expect(prompts[0]).toContain("git status");
  expect(prompts[0]).toContain("continue the work seamlessly");

  await takeOverSession(
    {
      ...base,
      provider: "antigravity",
      sessionTitle: "Review merge service",
      sourceProvider: "Claude Code",
      sourceStatus: "working",
      waitForConfirmation: true,
    },
    runtime,
  );
  expect(prompts[1]).toContain("wait for the user's confirmation");
});

test("my-takeover bulk.js collects all live agent sessions including exhausted ones and builds same-machine requests", async () => {
  const bulkModPath = path.resolve(
    import.meta.dirname,
    "../../private_dot_config/herdr-app/mods/my-takeover/bulk.js",
  );
  const rawMod: unknown = await import(pathToFileURL(bulkModPath).href);
  const mod = z
    .object({
      collectBulkSessions: z.function({
        input: [z.unknown()],
        output: z.unknown(),
      }),
      eligibleForTarget: z.function({
        input: [z.unknown(), z.unknown(), z.unknown()],
        output: z.unknown(),
      }),
      buildBulkRequests: z.function({
        input: [z.unknown()],
        output: z.unknown(),
      }),
    })
    .parse(rawMod);

  const sessions = mod.collectBulkSessions({
    spaces: [
      {
        id: "sp1",
        name: "monorepo",
        folder: "/repo",
        machine: null,
        tabs: [
          { id: "tb1", index: 1, name: "cc-task", named: true, panes: 1 },
          { id: "tb2", index: 2, name: "agy-task", named: true, panes: 1 },
        ],
      },
      {
        id: "sp2",
        name: "remote",
        folder: "/srv/repo",
        machine: "karpathy",
        tabs: [
          { id: "tb3", index: 1, name: "karpathy-cc", named: true, panes: 1 },
        ],
      },
    ],
    panes: [
      {
        pane: "p1",
        terminal: "t1",
        tab: "tb1",
        cwd: "/repo",
        app: "claude-code",
        status: "idle",
        program: { key: "claude", name: "Claude Code", agent: true },
      },
      {
        pane: "p2",
        terminal: "t2",
        tab: "tb2",
        cwd: "/repo",
        app: "antigravity",
        status: "working",
        program: { key: "agy", name: "Antigravity", agent: true },
      },
      {
        pane: "p3",
        terminal: "karpathy/t3",
        tab: "tb3",
        cwd: "/srv/repo",
        app: "claude-code",
        status: "blocked",
        program: { key: "claude", name: "Claude Code", agent: true },
      },
      {
        pane: "p-shell",
        terminal: "t-shell",
        tab: "tb1",
        cwd: "/repo",
        program: { key: "zsh", name: "zsh", agent: false },
      },
      {
        pane: "p-dead",
        terminal: "t-dead",
        tab: "tb1",
        cwd: "/repo",
        app: "claude-code",
        program: { key: "claude", name: "Claude Code", agent: true },
      },
    ],
    terminals: [
      { address: "t1", state: "live" },
      { address: "t2", state: "live" },
      { address: "karpathy/t3", state: "live" },
      { address: "t-shell", state: "live" },
      { address: "t-dead", state: "exited" },
      { address: "t-parked-sub", state: "live", parent: "t1" },
    ],
    agents: [
      { address: "t1", status: "idle" },
      { address: "t2", status: "working" },
      { address: "karpathy/t3", status: "blocked" },
    ],
    exhausted: { "claude-code": { reason: "5-hour exhausted (95% used)" } },
  });

  const sessionList = z
    .array(
      z.object({
        terminal: z.string(),
        sourceProvider: z.string().nullable(),
        machine: z.string().nullable(),
        limited: z.boolean(),
      }),
    )
    .parse(sessions);

  expect(sessionList).toHaveLength(3);
  expect(sessionList.map((s) => s.terminal)).toEqual([
    "karpathy/t3",
    "t1",
    "t2",
  ]);

  const selected = new Set(sessionList.map((s) => s.terminal));
  const rawEligible: unknown = mod.eligibleForTarget(
    sessions,
    selected,
    "antigravity",
  );
  const eligible = z
    .array(z.object({ terminal: z.string() }))
    .parse(rawEligible);
  expect(eligible.map((s) => s.terminal)).toEqual(["karpathy/t3", "t1"]);

  const payload = parseBulkRequest(
    JSON.stringify(
      mod.buildBulkRequests({
        sessions: rawEligible,
        targetProvider: "antigravity",
        agentArgs: [],
        safe: false,
        agentEnv: {},
        note: "CC hit limit",
        windowsLocal: false,
        fallbackHome: "/Users/jerred",
      }),
    ),
  );
  expect(payload.staggerMs).toBe(3000);
  expect(payload.requests).toHaveLength(2);
  expect(payload.requests[0]?.machine).toBe("karpathy");
  expect(payload.requests[0]?.targetMachine).toBe("karpathy");
  expect(payload.requests[0]?.launcher).toBe("auto");
  expect(payload.requests[0]?.focus).toBe(false);
  expect(payload.requests[0]?.sessionTitle).toBe("karpathy-cc");
  expect(payload.requests[0]?.sourceProvider).toBe("Claude Code");
  expect(payload.requests[0]?.sourceStatus).toBe("blocked");
  expect(payload.requests[0]?.waitForConfirmation).toBe(false);
  expect(payload.requests[1]?.note).toBe("CC hit limit");
});

test("discoverLocalSessionArtifacts resolves sessionFile, Claude plan files, and carries over model tier, effort, and plan mode", async () => {
  const tempHome = await mkdtemp(path.join(os.tmpdir(), "takeover-art-"));
  try {
    const sessionsDir = path.join(
      tempHome,
      ".local/state/agent-reporter/sessions",
    );
    const plansDir = path.join(tempHome, ".claude/plans");
    await mkdir(sessionsDir, { recursive: true });
    await mkdir(plansDir, { recursive: true });
    const planFile = path.join(plansDir, "my-feature.md");
    const transcriptFile = path.join(tempHome, "session.jsonl");
    await writeFile(planFile, "# Plan\n");
    await writeFile(transcriptFile, `{"text":"Plan saved at ${planFile}"}\n`);
    await writeFile(
      path.join(sessionsDir, "identity-claude-1.json"),
      JSON.stringify({
        agentKey: "claude-code:abc",
        harness: "claude-code",
        sessionId: "abc",
        sessionFile: transcriptFile,
        cwd: "/repo",
        hcTerminal: "t7",
        model: "claude-sonnet-4-6",
        effort: "high",
        updatedAt: "2026-12-26T12:00:00Z",
      }),
    );

    expect(extractClaudePlanPaths(`foo ${planFile} bar ${planFile}`)).toEqual([
      planFile,
    ]);
    const artifacts = await discoverLocalSessionArtifacts({
      homeDir: tempHome,
      terminal: "t7",
      cwd: "/repo",
      sourceArgv: ["claude", "--permission-mode", "plan"],
    });
    expect(artifacts?.sessionFile).toBe(transcriptFile);
    expect(artifacts?.planFiles).toEqual([planFile]);
    expect(artifacts?.planMode).toBe(true);

    // Carry over plan mode + tier/effort onto Antigravity when user left defaults.
    const agyCarry = resolveCarryOver({
      artifacts,
      targetProvider: "antigravity",
      existingArgs: [],
      existingSafe: false,
    });
    expect(agyCarry.safe).toBe(true);
    expect(agyCarry.extraArgs).toEqual([
      "--mode",
      "plan",
      "--model",
      "gemini-pro-orchestrator-neon",
    ]);

    // Non-plan sonnet + high carries over mid tier + high effort onto Antigravity.
    const agyNonPlan = resolveCarryOver({
      artifacts:
        artifacts === null
          ? null
          : { ...artifacts, planMode: false, model: "claude-opus-5-6" },
      targetProvider: "antigravity",
      existingArgs: [],
      existingSafe: false,
    });
    expect(agyNonPlan.extraArgs).toEqual(["--effort", "high"]);
    expect(agyNonPlan.extraEnv).toEqual({ AGENT_EFFORT: "high" });
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});

test("agy-trust-workspace trusts monorepo and its Herdr worktrees atomically and rejects unrelated dirs", async () => {
  const tempHome = await mkdtemp(path.join(os.tmpdir(), "agy-trust-"));
  try {
    const repo = path.join(tempHome, "git/monorepo");
    const wt = path.join(tempHome, ".herdr/worktrees/monorepo/foo");
    const other = path.join(tempHome, "git/other-repo");
    expect(isTrustedRepoWorkspace(repo, tempHome)).toBe(true);
    expect(isTrustedRepoWorkspace(wt, tempHome)).toBe(true);
    expect(isTrustedRepoWorkspace(other, tempHome)).toBe(false);

    const settingsPath = path.join(
      tempHome,
      ".gemini/antigravity-cli/settings.json",
    );
    expect(await ensureTrustedWorkspace(settingsPath, wt)).toBe(true);
    expect(await ensureTrustedWorkspace(settingsPath, wt)).toBe(false);
    const saved = z
      .object({ trustedWorkspaces: z.array(z.string()) })
      .parse(JSON.parse(await readFile(settingsPath, "utf8")));
    expect(saved.trustedWorkspaces).toEqual([path.resolve(wt)]);
  } finally {
    await rm(tempHome, { recursive: true, force: true });
  }
});
