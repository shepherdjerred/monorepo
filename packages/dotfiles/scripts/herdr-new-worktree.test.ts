import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  activeRun,
  createWorktree,
  failedRun,
  launch,
  parseRequest,
  repoName,
  slug,
  startDetachedToolkit,
  type ExecResult,
  type Request,
  type Runtime,
} from "../bin/herdr_new_worktree_core.ts";
import {
  formatWorktreeJsonOutcome,
  terminalLabels,
} from "../bin/herdr_new_worktree_labels.ts";
import { parseRequest as parseTakeover } from "../bin/takeover/request.ts";
import { prepareFirstMessage } from "../bin/herdr_new_worktree_prompt.ts";
import { parseAllocation } from "../bin/herdr_worktree/timing.ts";
import {
  type CapturedProcess,
  dispatchWorkerCli,
  hcExecBusy,
  HEADLESS_SPACE_ERROR,
  headlessSpaceArgs,
  parseHcRunAddress,
  resolveNamingKey,
  retryWhileHcExecBusy,
  type WorkerRunOptions,
} from "../bin/herdr_worker_cli.ts";
import {
  agentWorktreeRecordPath,
  writeAgentWorktreeRecord,
  type AgentWorktreeRecord,
} from "../bin/herdr_worktree_pool_record.ts";

const base: Request = {
  message: "- fix the cache",
  provider: "codex",
  machine: null,
  repoMain: "/repo",
  repoTop: "/repo",
  root: "/home/.herdr/worktrees/repo",
  agentArgs: [],
  safe: false,
  launcher: "wrapper",
  argv: null,
  tab: null,
  sendMessage: true,
};
const named = { branch: "fix-cache", title: "Fix the cache" };
const ok: ExecResult = { code: 0, stdout: "", stderr: "" };
const steps: string[] = [];

function fakeRuntime(
  overrides: Partial<Runtime> = {},
  existing: readonly string[] = [],
) {
  const allocations: (readonly [Request, string])[] = [];
  const spaces: Record<string, unknown>[] = [];
  const spaceLabels: (Readonly<Record<string, string>> | undefined)[] = [];
  const hc: string[][] = [];
  const runtime: Runtime = {
    name: () => Promise.resolve(named),
    allocate(request, name) {
      allocations.push([request, name]);
      for (let n = 1; ; n++) {
        const candidate = n === 1 ? name : `${name}-${String(n)}`;
        if (request.branch !== undefined || !existing.includes(candidate))
          return Promise.resolve({
            branch: candidate,
            path: `${request.root}/${slug(candidate)}`,
            dedupe: "started",
          });
      }
    },
    newSpace(args, labels) {
      spaces.push(args);
      spaceLabels.push(labels);
      return Promise.resolve("t9");
    },
    hc(args) {
      hc.push(args);
      if (args[0] === "get")
        return Promise.resolve({
          ...ok,
          stdout: JSON.stringify({ status: { state: "idle" } }),
        });
      return Promise.resolve(ok);
    },
    sleep: () => Promise.resolve(),
    ...overrides,
  };
  return { runtime, allocations, spaces, spaceLabels, hc };
}

test("allocator timings keep only known numeric stages and allow older peers", () => {
  const allocation = { branch: "demo", path: "/repo/demo" };
  const parse = (stageMs?: unknown) =>
    parseAllocation(JSON.stringify({ ...allocation, stageMs }));
  expect(parse()).toEqual({ ...allocation, dedupe: "skipped", timings: {} });
  expect(parse({ fetch: 10, claim: 0, message: "private" }).timings).toEqual({
    fetch: 10,
    claim: 0,
  });
  expect(() => parse({ checkout: -1 })).toThrow("Invalid allocator");
});

test("requests are checked strictly", () => {
  expect(parseRequest(JSON.stringify(base))).toEqual(base);
  expect(() => parseRequest("[]")).toThrow("JSON object");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, agentArgs: [1] })),
  ).toThrow("agentArgs");
  expect(() => parseRequest(JSON.stringify({ ...base, message: "" }))).toThrow(
    "message",
  );
  expect(() => parseRequest(JSON.stringify({ ...base, safe: "no" }))).toThrow(
    "safe",
  );
  expect(() =>
    parseRequest(JSON.stringify({ ...base, launcher: undefined })),
  ).toThrow("launcher");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, launcher: "fish" })),
  ).toThrow("launcher");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, sendMessage: "yes" })),
  ).toThrow("sendMessage");
  expect(
    parseRequest(JSON.stringify({ ...base, sendMessage: undefined })),
  ).toMatchObject({ sendMessage: true });
  expect(
    parseRequest(JSON.stringify({ ...base, title: undefined })),
  ).not.toHaveProperty("title");
  expect(
    parseRequest(JSON.stringify({ ...base, title: null })),
  ).not.toHaveProperty("title");
  expect(
    parseRequest(JSON.stringify({ ...base, title: "INC-7: Storage" })),
  ).toMatchObject({ title: "INC-7: Storage" });
  expect(() => parseRequest(JSON.stringify({ ...base, title: "" }))).toThrow(
    "title",
  );
  expect(() => parseRequest(JSON.stringify({ ...base, title: 42 }))).toThrow(
    "title",
  );
  expect(() =>
    parseRequest(JSON.stringify({ ...base, message: "   " })),
  ).toThrow("message");
  expect(() =>
    parseRequest(
      JSON.stringify({
        ...base,
        branch: "incident/inc-7",
        sendMessage: true,
        message: "   ",
      }),
    ),
  ).toThrow("message");
  expect(
    parseRequest(
      JSON.stringify({
        ...base,
        branch: "incident/inc-7",
        sendMessage: undefined,
        message: "",
      }),
    ),
  ).toMatchObject({
    branch: "incident/inc-7",
    sendMessage: false,
    message: "",
  });
  expect(
    parseRequest(
      JSON.stringify({
        ...base,
        branch: "incident/inc-7",
        title: "INC-7: Storage",
        sendMessage: true,
        message: "  claim INC-7  ",
      }),
    ),
  ).toMatchObject({
    branch: "incident/inc-7",
    title: "INC-7: Storage",
    sendMessage: true,
    message: "claim INC-7",
  });
});

test("on Windows an agent starts as its profile wrapper, agent-safe for plan modes", () => {
  const windows = { ...base, launcher: "profile" as const };
  expect(launch(windows, named)).toEqual({
    argv: ["codex", "--"],
    task: "- fix the cache",
    typed: false,
  });
  expect(
    launch(
      {
        ...windows,
        provider: "claude-code",
        agentArgs: ["--permission-mode", "plan"],
        safe: true,
      },
      named,
    ).argv,
  ).toEqual([
    "agent-safe",
    "claude",
    "--permission-mode",
    "plan",
    "--name",
    "Fix the cache",
    "--",
  ]);
  expect(launch({ ...windows, provider: "grok" }, named).argv).toEqual([
    "grok",
    "--",
  ]);
  expect(() => launch({ ...windows, provider: "cursor" }, named)).toThrow(
    "cursor",
  );
  expect(() => launch({ ...windows, provider: "nope" }, named)).toThrow("nope");
});

test("a caller's own program gets the message as its task, and keeps its tab", async () => {
  const custom = { ...base, provider: null, argv: ["pi"], tab: "work" };
  expect(launch(custom, named)).toEqual({
    argv: ["pi"],
    task: "- fix the cache",
    typed: false,
  });
  const fake = fakeRuntime();
  await createWorktree(custom, fake.runtime, (update) => {
    steps.push(update.step);
  });
  expect(fake.spaces[0]).toMatchObject({ tab: "work", argv: ["pi"] });
  expect(
    parseRequest(JSON.stringify({ ...base, argv: undefined, tab: undefined })),
  ).toMatchObject({ argv: null, tab: null });
});

test("an active run names the repo and carries no message", () => {
  const run = activeRun(
    {
      ...base,
      machine: "mac-mini",
      root: "/Users/jerred/.herdr/worktrees/monorepo",
      message: "secret prompt",
    },
    {
      step: "worktree",
      title: "Fix the cache",
      branch: "fix-cache",
      path: "/Users/jerred/.herdr/worktrees/monorepo/fix-cache",
    },
    42,
  );
  expect(run).toEqual({
    pid: 42,
    machine: "mac-mini",
    repo: "monorepo",
    step: "worktree",
    title: "Fix the cache",
    branch: "fix-cache",
    path: "/Users/jerred/.herdr/worktrees/monorepo/fix-cache",
  });
  expect(JSON.stringify(run)).not.toContain("secret prompt");
  expect(repoName(String.raw`C:\Users\Jerred\.herdr\worktrees\monorepo`)).toBe(
    "monorepo",
  );
  expect(repoName("/Users/jerred/.herdr/worktrees/monorepo/")).toBe("monorepo");
});

test("slug turns slashes and spaces into dashes", () => {
  expect(slug("feat/new thing")).toBe("feat-new-thing");
});

test("most agents get the message as a protected trailing argument", () => {
  expect(launch(base, named)).toEqual({
    argv: ["codex", "--"],
    task: "- fix the cache",
    typed: false,
  });
});

test("Claude also gets the title, plan modes skip bypass flags", () => {
  expect(
    launch(
      {
        ...base,
        provider: "claude-code",
        agentArgs: ["--permission-mode", "plan"],
        safe: true,
      },
      named,
    ).argv,
  ).toEqual([
    "env",
    "AGENT_SAFE=1",
    "claude",
    "--permission-mode",
    "plan",
    "--name",
    "Fix the cache",
    "--",
  ]);
});

test("Antigravity takes -i, other agents take a task, a shell gets nothing", () => {
  expect(launch({ ...base, provider: "antigravity" }, named)).toEqual({
    argv: ["agy", "-i", "- fix the cache"],
    task: null,
    typed: false,
  });
  expect(launch({ ...base, provider: "grok" }, named)).toEqual({
    argv: ["grok", "--"],
    task: "- fix the cache",
    typed: false,
  });
  expect(launch({ ...base, provider: null }, named)).toEqual({
    argv: null,
    task: null,
    typed: false,
  });
});

test("when sendMessage is false, branch and tab are still named from description without sending a prompt", async () => {
  expect(launch({ ...base, sendMessage: false }, named)).toEqual({
    argv: ["codex"],
    task: null,
    typed: false,
  });
  expect(
    launch({ ...base, provider: "antigravity", sendMessage: false }, named),
  ).toEqual({
    argv: ["agy"],
    task: null,
    typed: false,
  });
  expect(
    launch({ ...base, provider: "claude-code", sendMessage: false }, named),
  ).toEqual({
    argv: ["claude", "--name", "Fix the cache"],
    task: null,
    typed: false,
  });
  const fake = fakeRuntime();
  const outcome = await createWorktree(
    { ...base, provider: "grok", sendMessage: false },
    fake.runtime,
    (update) => {
      steps.push(update.step);
    },
  );
  expect(outcome.messageSent).toBe("none");
  expect(fake.hc).toEqual([["label", "t9", "agent.task=Fix the cache"]]);
  expect(fake.spaces[0]).toEqual({
    folder: "/home/.herdr/worktrees/repo/fix-cache",
    machine: "",
    focus: false,
    name: "Fix the cache",
    argv: ["grok"],
  });
});

test("creates a fresh branch and named space on the right machine with the default tab", async () => {
  const fake = fakeRuntime({}, ["fix-cache"]);
  const outcome = await createWorktree(
    { ...base, machine: "mac-mini" },
    fake.runtime,
    (update) => {
      steps.push(update.step);
    },
  );
  expect(outcome).toEqual({
    branch: "fix-cache-2",
    title: "Fix the cache",
    path: "/home/.herdr/worktrees/repo/fix-cache-2",
    terminal: "t9",
    messageSent: "argument",
    dedupe: "started",
  });
  expect(fake.allocations).toEqual([
    [{ ...base, machine: "mac-mini" }, "fix-cache"],
  ]);
  expect(fake.spaces).toEqual([
    {
      folder: "/home/.herdr/worktrees/repo/fix-cache-2",
      machine: "mac-mini",
      focus: false,
      name: "Fix the cache",
      argv: ["codex", "--"],
      task: "- fix the cache",
    },
  ]);
  expect(fake.hc).toEqual([
    ["label", "mac-mini/t9", "agent.task=Fix the cache"],
  ]);
});

test("an explicit branch with omitted sendMessage skips naming and opens an unnamed background space", async () => {
  const fake = fakeRuntime({
    name: () => Promise.reject(new Error("Unexpected naming")),
  });
  const request = parseRequest(
    JSON.stringify({ ...base, branch: "feat/keep", sendMessage: undefined }),
  );
  const outcome = await createWorktree(request, fake.runtime, (update) => {
    steps.push(update.step);
  });
  expect(outcome).toMatchObject({
    branch: "feat/keep",
    title: null,
    messageSent: "none",
  });
  expect(fake.spaces).toEqual([
    {
      folder: "/home/.herdr/worktrees/repo/feat-keep",
      machine: "",
      focus: false,
      argv: ["codex"],
    },
  ]);
  expect(fake.hc).toEqual([]);
});

test("an explicit branch with title and sendMessage skips naming, names the space, and sends the message", async () => {
  const fake = fakeRuntime({
    name: () => Promise.reject(new Error("Unexpected naming")),
  });
  const request = parseRequest(
    JSON.stringify({
      ...base,
      provider: "claude-code",
      branch: "incident/inc-7",
      title: "INC-7: Storage is read-only",
      tab: "INC-7 commander",
      sendMessage: true,
      message: "You are the incident commander for INC-7.",
    }),
  );
  const outcome = await createWorktree(request, fake.runtime, (update) => {
    steps.push(update.step);
  });
  expect(outcome).toEqual({
    branch: "incident/inc-7",
    title: "INC-7: Storage is read-only",
    path: "/home/.herdr/worktrees/repo/incident-inc-7",
    terminal: "t9",
    messageSent: "argument",
    dedupe: "started",
  });
  expect(fake.spaces).toEqual([
    {
      folder: "/home/.herdr/worktrees/repo/incident-inc-7",
      machine: "",
      focus: false,
      name: "INC-7: Storage is read-only",
      tab: "INC-7 commander",
      argv: ["claude", "--name", "INC-7: Storage is read-only", "--"],
      task: "You are the incident commander for INC-7.",
    },
  ]);
  expect(fake.hc).toEqual([
    ["label", "t9", "agent.task=INC-7: Storage is read-only"],
  ]);
});

test("headless hc run fallback matches only missing-GUI errors and builds exact arguments", () => {
  for (const text of [
    "no Herdr window open",
    "connect /run/user/1000/herdr-app.sock: Connection refused",
    "ENOENT: no such file or directory, posix_spawn '/home/u/.local/bin/herdr-app'",
    "failed to connect to /tmp/herdr-app.sock",
  ])
    expect(HEADLESS_SPACE_ERROR.test(text)).toBe(true);

  for (const text of ["invalid JSON payload", "permission denied", ""])
    expect(HEADLESS_SPACE_ERROR.test(text)).toBe(false);

  expect(
    headlessSpaceArgs({
      folder: "/home/u/.herdr/worktrees/monorepo/incident-inc-7",
      machine: "",
      name: "INC-7: Storage is read-only",
      argv: ["claude", "--"],
      task: "You are the incident commander.",
    }),
  ).toEqual([
    "run",
    "--bg",
    "--json",
    "--keep",
    "--no-parent",
    "--outlive-parent",
    "--cwd",
    "/home/u/.herdr/worktrees/monorepo/incident-inc-7",
    "--label",
    "agent.task=INC-7: Storage is read-only",
    "--",
    "claude",
    "--",
    "You are the incident commander.",
  ]);

  expect(
    headlessSpaceArgs({
      folder: "/home/u/.herdr/worktrees/monorepo/incident-inc-7",
      machine: "karpathy",
      argv: ["codex"],
    }),
  ).toEqual([
    "run",
    "--bg",
    "--json",
    "--keep",
    "--no-parent",
    "--outlive-parent",
    "--cwd",
    "/home/u/.herdr/worktrees/monorepo/incident-inc-7",
    "--on",
    "karpathy",
    "--",
    "codex",
  ]);

  expect(headlessSpaceArgs({ folder: "/repo", machine: "" })).toBeNull();
  expect(
    headlessSpaceArgs({ folder: "/repo", machine: "", argv: [] }),
  ).toBeNull();
  expect(
    headlessSpaceArgs({ folder: "", machine: "", argv: ["codex"] }),
  ).toBeNull();

  expect(
    parseHcRunAddress(
      JSON.stringify({ address: "t91", agent: "codex", state: "live" }),
    ),
  ).toBe("t91");
  expect(parseHcRunAddress(JSON.stringify({ address: "karpathy/t4" }))).toBe(
    "karpathy/t4",
  );
  expect(() => parseHcRunAddress(JSON.stringify({ state: "live" }))).toThrow(
    "no address",
  );
});

const planRequest: Request = {
  ...base,
  choice: { mode: "plan", model: null, effort: null },
};

function recordStep(update: { step: string }) {
  steps.push(update.step);
}

function planRuntime(
  screens: string[],
  { turn = 0, started = true, app = "codex" } = {},
) {
  let state = "blocked";
  const fake = fakeRuntime({
    hc(args) {
      fake.hc.push(args);
      if (args[0] === "keys" && args[2] === "enter") state = "working";
      let stdout = "";
      if (args[0] === "get") {
        stdout = JSON.stringify({
          state: "live",
          turn,
          status: { app, state },
        });
        if (state === "blocked") state = "idle";
      }
      if (args[0] === "read") stdout = screens.shift() ?? "";
      if (args[0] === "send") stdout = JSON.stringify({ started });
      return Promise.resolve({ ...ok, stdout });
    },
  });
  return fake;
}

test("Codex waits for the Plan footer before sending a remote first message exactly once", async () => {
  const fake = planRuntime([
    "› Ask Codex to do anything\n? for shortcuts",
    "• Model changed to high for Plan mode.\n? for shortcuts",
    "  Vim: Insert · Plan mode (shift+tab to cycle) · ⚠ 1 warning\n",
  ]);
  const stageMs = {};
  const outcome = await createWorktree(
    { ...planRequest, machine: "mac-mini", agentArgs: ["-m", "model"] },
    { ...fake.runtime, stageMs },
    recordStep,
  );
  expect(stageMs).toEqual({
    allocation: expect.any(Number),
    space: expect.any(Number),
    promptReady: expect.any(Number),
    firstMessage: expect.any(Number),
  });
  expect(outcome.messageSent).toBe("typed");
  expect(fake.spaces[0]?.["argv"]).toEqual([
    "env",
    "AGENT_SAFE=1",
    "codex",
    "-m",
    "model",
  ]);
  expect(fake.spaces[0]).not.toHaveProperty("task");
  expect(fake.hc.map(([command]) => command)).toEqual([
    "label",
    "get",
    "get",
    "read",
    "keys",
    "get",
    "read",
    "get",
    "read",
    "send",
  ]);
  expect(fake.hc).toContainEqual(["keys", "mac-mini/t9", "shift+tab"]);
  expect(fake.hc.at(-1)).toEqual([
    "send",
    "mac-mini/t9",
    "--json",
    "--if",
    "idle",
    "--",
    base.message,
  ]);
});

test("Codex Plan works on Windows with sending off and preserves an already-selected Plan", async () => {
  const fake = planRuntime(["  Plan mode\n"]);
  const stageMs = {};
  const outcome = await createWorktree(
    { ...planRequest, launcher: "profile", sendMessage: false },
    { ...fake.runtime, stageMs },
    recordStep,
  );
  expect(stageMs).toHaveProperty("promptReady");
  expect(stageMs).not.toHaveProperty("firstMessage");
  expect(outcome.messageSent).toBe("none");
  expect(fake.spaces[0]?.["argv"]).toEqual(["agent-safe", "codex"]);
  expect(fake.spaces[0]).not.toHaveProperty("task");
  expect(fake.hc.map(([command]) => command)).toEqual([
    "label",
    "get",
    "get",
    "read",
  ]);
});

test("Codex Plan never submits on a missing footer, another app, or an existing turn", async () => {
  for (const fake of [
    planRuntime(["Plan mode\n? for shortcuts"]),
    planRuntime(["Plan mode"], { app: "shell" }),
    planRuntime(["Plan mode"], { turn: 1 }),
  ]) {
    await expect(
      createWorktree(planRequest, fake.runtime, recordStep),
    ).rejects.toThrow(/Plan/);
    expect(
      fake.hc.filter(([cmd]) => cmd === "keys").length,
    ).toBeLessThanOrEqual(1);
    expect(fake.hc.some(([cmd]) => cmd === "send")).toBe(false);
  }
  expect(() =>
    launch({ ...planRequest, agentArgs: ["--image", "snip.png"] }, named),
  ).toThrow("images");
});

test("an unconfirmed Codex send is reported without a second submission", async () => {
  const fake = planRuntime(
    ["Plan mode", "› edited draft\n\n  GPT\n  Plan mode"],
    { started: false },
  );
  await expect(
    createWorktree(planRequest, fake.runtime, recordStep),
  ).rejects.toThrow("could not confirm");
  expect(fake.hc.filter(([cmd]) => cmd === "send")).toHaveLength(1);
  expect(fake.hc.some(([cmd]) => cmd === "keys")).toBe(false);
});

test("only Enter is retried for an unchanged multiline Windows Plan draft", async () => {
  const fake = planRuntime(
    [
      "Plan mode",
      '› Check [Image 1]\n  Open "C:/Temp/file.png"\n\n\n  GPT\n  Vim: Insert · Plan mode\n',
    ],
    { started: false },
  );
  const outcome = await createWorktree(
    {
      ...planRequest,
      launcher: "profile",
      message: 'Check [Image 1]\nOpen "C:/Temp/file.png"',
    },
    fake.runtime,
    recordStep,
  );
  expect(outcome.messageSent).toBe("typed");
  expect(fake.hc.filter(([cmd]) => cmd === "send")).toHaveLength(1);
  expect(fake.hc.filter(([cmd]) => cmd === "keys")).toEqual([
    ["keys", "t9", "enter"],
  ]);
});

test("a typed first message waits until the agent is idle, at its machine address", async () => {
  let gets = 0;
  const fake = fakeRuntime({
    hc(args) {
      if (args[0] === "get") {
        gets++;
        const state = gets < 3 ? "blocked" : "idle";
        return Promise.resolve({
          ...ok,
          stdout: JSON.stringify({ status: { state } }),
        });
      }
      fake.hc.push(args);
      return Promise.resolve(ok);
    },
  });
  await prepareFirstMessage(fake.runtime, "mac-mini/t9", {
    ...base,
    provider: "grok",
  });
  expect(gets).toBe(3);
  expect(fake.hc).toEqual([["send", "mac-mini/t9", "- fix the cache"]]);
});

test("failures stop before any side effect they depend on", async () => {
  const naming = fakeRuntime({
    name: () => Promise.reject(new Error("OpenAI 401: bad key")),
  });
  await expect(
    createWorktree(base, naming.runtime, (update) => {
      steps.push(update.step);
    }),
  ).rejects.toThrow("OpenAI 401");
  expect(naming.allocations).toEqual([]);
  const adding = fakeRuntime({
    allocate: () => Promise.reject(new Error("fatal: path exists")),
  });
  await expect(
    createWorktree(base, adding.runtime, (update) => {
      steps.push(update.step);
    }),
  ).rejects.toThrow("fatal: path exists");
  expect(adding.spaces).toEqual([]);
});

test("a checkout with unavailable dedupe still opens its space", async () => {
  const fake = fakeRuntime({
    allocate: (request) =>
      Promise.resolve({
        branch: "work",
        path: `${request.root}/work`,
        dedupe: "skipped",
      }),
  });
  const outcome = await createWorktree(base, fake.runtime, (update) => {
    steps.push(update.step);
  });
  expect(outcome).toMatchObject({ terminal: "t9", dedupe: "skipped" });
  expect(fake.spaces).toHaveLength(1);
});

test("the detached toolkit starter reports a missing toolkit instead of failing", async () => {
  expect(
    await startDetachedToolkit("/nonexistent/.local/bin/toolkit", "/", ["x"]),
  ).toBe(false);
});

test("resolveNamingKey uses the OS workstation secret store without calling 1Password", async () => {
  let opCalls = 0;
  const key = await resolveNamingKey({
    service: "monorepo-workstation-herdr-naming-llm-gateway-key",
    ref: "op://vault/item/credential",
    readStore: () => Promise.resolve("  sk-from-dpapi\n"),
    readOnePassword: () => {
      opCalls++;
      return Promise.resolve("sk-from-op");
    },
  });
  expect(key).toBe("sk-from-dpapi");
  expect(opCalls).toBe(0);
});

test("resolveNamingKey falls back to 1Password when not enrolled and surfaces store errors", async () => {
  const fallback = await resolveNamingKey({
    service: "monorepo-workstation-herdr-naming-llm-gateway-key",
    ref: "op://vault/item/credential",
    readStore: () => Promise.resolve(null),
    readOnePassword: () => Promise.resolve("sk-from-op\n"),
  });
  expect(fallback).toBe("sk-from-op");

  await expect(
    resolveNamingKey({
      service: "monorepo-workstation-herdr-naming-llm-gateway-key",
      ref: "op://vault/item/credential",
      readStore: () => Promise.reject(new Error("Windows DPAPI: corrupt blob")),
      readOnePassword: () => Promise.resolve("sk-from-op"),
    }),
  ).rejects.toThrow("Windows DPAPI: corrupt blob");
});

test("launch exports AGENT_EFFORT via env when agentEnv is provided", () => {
  const parsed = parseRequest(
    JSON.stringify({
      ...base,
      provider: "claude-code",
      agentArgs: ["--effort", "high"],
      agentEnv: { AGENT_EFFORT: "high" },
    }),
  );
  expect(parsed.agentEnv).toEqual({ AGENT_EFFORT: "high" });
  expect(launch(parsed, named).argv).toEqual([
    "env",
    "AGENT_EFFORT=high",
    "claude",
    "--effort",
    "high",
    "--name",
    "Fix the cache",
    "--",
  ]);
  expect(launch({ ...parsed, safe: true }, named).argv).toEqual([
    "env",
    "AGENT_SAFE=1",
    "AGENT_EFFORT=high",
    "claude",
    "--effort",
    "high",
    "--name",
    "Fix the cache",
    "--",
  ]);
  expect(() =>
    parseRequest(JSON.stringify({ ...base, agentEnv: { AGENT_EFFORT: 42 } })),
  ).toThrow("agentEnv");
});

test("createWorktree persists agent-reporter worktree record best-effort without blocking", async () => {
  const recorded: AgentWorktreeRecord[] = [];
  const fake = fakeRuntime({
    hostname: () => "macbook",
    now: () => "2026-12-06T23:00:00.000Z",
    recordWorktree(record) {
      recorded.push(record);
      return Promise.resolve();
    },
  });
  await createWorktree(base, fake.runtime, (update) => {
    steps.push(update.step);
  });
  expect(recorded).toEqual([
    {
      hostname: "macbook",
      path: "/home/.herdr/worktrees/repo/fix-cache",
      repo: "repo",
      branch: "fix-cache",
      createdByAgent: true,
      createdAt: "2026-12-06T23:00:00.000Z",
      herdrSpace: "Fix the cache",
    },
  ]);

  const failingRecorder = fakeRuntime({
    recordWorktree: () => Promise.reject(new Error("disk full")),
  });
  const outcome = await createWorktree(base, failingRecorder.runtime, () => {
    // This test does not inspect progress updates.
  });
  expect(outcome.branch).toBe("fix-cache");
});

test("writeAgentWorktreeRecord writes atomically under stateRoot and swallows errors", async () => {
  const stateRoot = await mkdtemp(path.join(tmpdir(), "agent-wt-record-"));
  try {
    const record: AgentWorktreeRecord = {
      hostname: "macbook",
      path: "/Users/jerred/.herdr/worktrees/monorepo/test-branch",
      repo: "monorepo",
      branch: "test-branch",
      createdByAgent: true,
      createdAt: "2026-12-06T23:00:00.000Z",
      herdrSpace: "sp-123",
    };
    const written = await writeAgentWorktreeRecord(record, { stateRoot });
    expect(written).toBe(agentWorktreeRecordPath(record.path, stateRoot));
    expect(await readdir(stateRoot)).toEqual([path.basename(written ?? "")]);
    expect(JSON.parse(await readFile(written ?? "", "utf8"))).toEqual(record);

    // Unwritable target (a regular file where a directory is expected) returns null without throwing.
    const blockingFile = path.join(stateRoot, "not-a-dir");
    await writeFile(blockingFile, "x", "utf8");
    expect(
      await writeAgentWorktreeRecord(record, {
        stateRoot: path.join(blockingFile, "nested"),
      }),
    ).toBeNull();
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

test("parseRequest validates optional retryId and choice metadata", () => {
  const withRetry = parseRequest(
    JSON.stringify({
      ...base,
      retryId: "abc-123_XYZ",
      choice: { mode: "plan", model: "gpt-5", effort: null },
    }),
  );
  expect(withRetry.retryId).toBe("abc-123_XYZ");
  expect(withRetry.choice).toEqual({
    mode: "plan",
    model: "gpt-5",
    effort: null,
  });
  expect(() =>
    parseRequest(JSON.stringify({ ...base, retryId: "../escape" })),
  ).toThrow("retryId");
  expect(() => parseRequest(JSON.stringify({ ...base, retryId: "" }))).toThrow(
    "retryId",
  );
  expect(() =>
    parseRequest(JSON.stringify({ ...base, choice: { mode: 123 } })),
  ).toThrow("choice.mode");
});

test("failedRun preserves the full request intent and strips retryId", () => {
  const saved = failedRun(
    {
      ...base,
      machine: "mac-mini",
      root: "/Users/jerred/.herdr/worktrees/monorepo",
      message: "investigate flaky CI tests\nand preserve prompt",
      choice: { mode: "plan", model: "o3", effort: "high" },
      retryId: "prev-run-1",
    },
    {
      title: "Investigate flaky CI tests",
      branch: "investigate-flaky-ci",
      path: null,
    },
    {
      step: "worktree",
      error: "fatal: path already exists",
      failedAt: "2026-12-06T19:45:00.000Z",
    },
  );
  expect(saved).toEqual({
    status: "failed",
    failedAt: "2026-12-06T19:45:00.000Z",
    machine: "mac-mini",
    repo: "monorepo",
    step: "worktree",
    error: "fatal: path already exists",
    title: "Investigate flaky CI tests",
    branch: "investigate-flaky-ci",
    path: null,
    request: {
      ...base,
      machine: "mac-mini",
      root: "/Users/jerred/.herdr/worktrees/monorepo",
      message: "investigate flaky CI tests\nand preserve prompt",
      choice: { mode: "plan", model: "o3", effort: "high" },
    },
  });
  expect(saved.request).not.toHaveProperty("retryId");
});

// What `hc exec --on <machine>` prints when the machine's core is full.
const execBusy: CapturedProcess = {
  code: 1,
  stdout: "",
  stderr:
    '{"error":{"hint":"try again when one is done","kind":"unavailable","message":"16 execs are running already"}}\n',
};
const execOk: CapturedProcess = {
  code: 0,
  stdout: '{"code":0,"stdout":"","stderr":""}',
  stderr: "",
};

function clock() {
  let t = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
  };
}

test("hcExecBusy recognises only the exec-slot refusal", () => {
  expect(hcExecBusy(execBusy)).toBe(true);
  expect(hcExecBusy(execOk)).toBe(false);
  expect(
    hcExecBusy({
      code: 3,
      stdout: "",
      stderr:
        '{"error":{"hint":"hc machine ls","kind":"not_found","message":"no machine karpathy"}}',
    }),
  ).toBe(false);
  expect(
    hcExecBusy({
      code: 1,
      stdout: "",
      stderr:
        '{"error":{"kind":"unavailable","message":"machine karpathy is not connected"}}',
    }),
  ).toBe(false);
  expect(hcExecBusy({ code: 1, stdout: "", stderr: "hc: not found" })).toBe(
    false,
  );
});

test("retryWhileHcExecBusy waits for a free slot, backing off", async () => {
  const c = clock();
  const results = [execBusy, execBusy, execBusy, execBusy, execBusy, execOk];
  let calls = 0;
  const r = await retryWhileHcExecBusy(
    async () => results[calls++] ?? execOk,
    c,
  );
  expect(r).toBe(execOk);
  expect(calls).toBe(6);
  expect(c.slept).toEqual([250, 500, 1000, 2000, 2000]);
});

test("retryWhileHcExecBusy returns other failures at once", async () => {
  const c = clock();
  const failure = { code: 1, stdout: "", stderr: "boom" };
  let calls = 0;
  const r = await retryWhileHcExecBusy(async () => {
    calls++;
    return failure;
  }, c);
  expect(r).toBe(failure);
  expect(calls).toBe(1);
  expect(c.slept).toEqual([]);
});

test("retryWhileHcExecBusy gives up with the refusal at the deadline", async () => {
  const c = clock();
  let calls = 0;
  const r = await retryWhileHcExecBusy(
    async () => {
      calls++;
      return execBusy;
    },
    { ...c, deadlineMs: 5000 },
  );
  expect(r).toBe(execBusy);
  // 250 + 500 + 1000 + 2000 = 3750; another 2000 would pass 5000.
  expect(c.slept).toEqual([250, 500, 1000, 2000]);
  expect(calls).toBe(5);
});

// The dialogs and the workers do not share a module. Windows agents start
// through the PowerShell profile. Every other machine, including a Linux
// remote opened from the Windows app, uses the wrapper.
const LAUNCHER_EXPRESSION = 'this.windowsTarget ? "profile" : "wrapper"';
const DIALOG_SOURCES = ["my-worktree/main.js", "my-takeover/main.js"] as const;

function launcherExpressions(source: string): string[] {
  return [...source.matchAll(/^\s*launcher:\s*([^,\n]+)/gm)].map((match) => {
    const expression = match[1];
    if (expression === undefined)
      throw new Error("launcher assignment has no expression");
    return expression.trim();
  });
}

test("Herdr dialogs only emit launchers both workers accept", async () => {
  const modDir = path.resolve(
    import.meta.dir,
    "../private_dot_config/herdr-app/mods",
  );
  for (const relative of DIALOG_SOURCES) {
    const source = await Bun.file(path.join(modDir, relative)).text();
    expect(launcherExpressions(source), relative).toEqual([
      LAUNCHER_EXPRESSION,
    ]);
    for (const launcher of ["profile", "wrapper"] as const) {
      expect(
        parseRequest(JSON.stringify({ ...base, machine: "karpathy", launcher }))
          .launcher,
        relative,
      ).toBe(launcher);
      expect(
        parseTakeover(
          JSON.stringify({
            terminal: "t7",
            space: "sp1",
            tab: "tb2",
            tabIndex: 2,
            pane: "p4",
            splitTab: false,
            cwd: "/repo",
            provider: "codex",
            machine: "karpathy",
            agentArgs: [],
            safe: false,
            launcher,
            note: null,
            prepared: null,
          }),
        ).launcher,
        relative,
      ).toBe(launcher);
    }
  }
});

test("parseRequest validates initiator and labels strictly", () => {
  expect(
    parseRequest(JSON.stringify({ ...base, initiator: "machine" })),
  ).toMatchObject({ initiator: "machine" });
  expect(
    parseRequest(JSON.stringify({ ...base, initiator: "human" })),
  ).toMatchObject({ initiator: "human" });
  expect(
    parseRequest(JSON.stringify({ ...base, initiator: null })),
  ).not.toHaveProperty("initiator");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, initiator: "bot" })),
  ).toThrow("initiator");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, initiator: 42 })),
  ).toThrow("initiator");

  expect(
    parseRequest(
      JSON.stringify({
        ...base,
        labels: { "tracker.issue": "AI-99", "agent.origin": "temporal" },
      }),
    ),
  ).toMatchObject({
    labels: { "tracker.issue": "AI-99", "agent.origin": "temporal" },
  });
  expect(
    parseRequest(JSON.stringify({ ...base, labels: {} })),
  ).not.toHaveProperty("labels");
  expect(() => parseRequest(JSON.stringify({ ...base, labels: [] }))).toThrow(
    "labels",
  );
  expect(() =>
    parseRequest(JSON.stringify({ ...base, labels: { "": "x" } })),
  ).toThrow("labels");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, labels: { "bad=key": "x" } })),
  ).toThrow("labels");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, labels: { key: "" } })),
  ).toThrow("labels");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, labels: { key: "   " } })),
  ).toThrow("labels");
  expect(() =>
    parseRequest(JSON.stringify({ ...base, labels: { key: 123 } })),
  ).toThrow("labels");
});

test("createWorktree applies initiator and custom labels to newSpace and hc label", async () => {
  const fake = fakeRuntime();
  const request = parseRequest(
    JSON.stringify({
      ...base,
      machine: "karpathy",
      initiator: "machine",
      labels: { "tracker.issue": "AI-42", "agent.role": "reviewer" },
    }),
  );
  await createWorktree(request, fake.runtime, (update) => {
    steps.push(update.step);
  });
  const expectedLabels = {
    "agent.task": "Fix the cache",
    "agent.initiator": "machine",
    "agent.origin": "machine",
    "tracker.issue": "AI-42",
    "agent.role": "reviewer",
  };
  expect(fake.spaceLabels[0]).toEqual(expectedLabels);
  expect(fake.hc).toEqual([
    [
      "label",
      "karpathy/t9",
      "agent.task=Fix the cache",
      "agent.initiator=machine",
      "agent.origin=machine",
      "tracker.issue=AI-42",
      "agent.role=reviewer",
    ],
  ]);

  // Custom agent.origin in request.labels overrides the default initiator origin.
  expect(
    terminalLabels(
      {
        ...base,
        initiator: "machine",
        labels: { "agent.origin": "temporal" },
      },
      null,
      false,
    ),
  ).toEqual({
    "agent.initiator": "machine",
    "agent.origin": "temporal",
  });
});

test("headlessSpaceArgs passes --label k=v atomically and deduplicates agent.task", () => {
  expect(
    headlessSpaceArgs(
      {
        folder: "/home/u/.herdr/worktrees/monorepo/fix-cache",
        machine: "karpathy",
        name: "Fix the cache",
        argv: ["claude", "--"],
        task: "Fix it",
      },
      {
        "agent.task": "Fix the cache",
        "agent.initiator": "machine",
        "agent.origin": "machine",
        "tracker.issue": "AI-7",
      },
    ),
  ).toEqual([
    "run",
    "--bg",
    "--json",
    "--keep",
    "--no-parent",
    "--outlive-parent",
    "--cwd",
    "/home/u/.herdr/worktrees/monorepo/fix-cache",
    "--on",
    "karpathy",
    "--label",
    "agent.task=Fix the cache",
    "--label",
    "agent.initiator=machine",
    "--label",
    "agent.origin=machine",
    "--label",
    "tracker.issue=AI-7",
    "--",
    "claude",
    "--",
    "Fix it",
  ]);
});

test("dispatchWorkerCli supports --json with --request-env and preserves backwards compatibility", async () => {
  const runs: (readonly [string, WorkerRunOptions])[] = [];
  let statusCalls = 0;
  const dispatch = (
    argv: readonly string[],
    env: Record<string, string | undefined> = {},
  ) =>
    dispatchWorkerCli({
      argv,
      binaryName: "herdr-new-worktree",
      dialogLabel: "new-worktree",
      requestVariable: "HERDR_WORKTREE_REQUEST",
      eventsPath: "/tmp/events.jsonl",
      env,
      onStatus: () => {
        statusCalls++;
        return Promise.resolve(0);
      },
      onRun: (json, options) => {
        runs.push([json, options]);
        return Promise.resolve(0);
      },
    });

  expect(await dispatch(["--status"])).toBe(0);
  expect(statusCalls).toBe(1);

  expect(await dispatch(['{"a":1}'])).toBe(0);
  expect(
    await dispatch(["--request-env"], { HERDR_WORKTREE_REQUEST: '{"b":2}' }),
  ).toBe(0);
  expect(
    await dispatch(["--request-env", "--json"], {
      HERDR_WORKTREE_REQUEST: '{"c":3}',
    }),
  ).toBe(0);
  expect(
    await dispatch(["--json", "--request-env"], {
      HERDR_WORKTREE_REQUEST: '{"d":4}',
    }),
  ).toBe(0);
  expect(await dispatch(["--json", '{"e":5}'])).toBe(0);
  expect(runs).toEqual([
    ['{"a":1}', { json: false }],
    ['{"b":2}', { json: false }],
    ['{"c":3}', { json: true }],
    ['{"d":4}', { json: true }],
    ['{"e":5}', { json: true }],
  ]);

  expect(await dispatch(["--status", "--json"])).toBe(2);
  expect(await dispatch(["--json", "--json", "--request-env"])).toBe(2);
  expect(await dispatch(["--request-env", "--json"], {})).toBe(2);
});

test("formatWorktreeJsonOutcome formats single-line success and failure payloads", () => {
  expect(
    JSON.parse(
      formatWorktreeJsonOutcome({
        ok: true,
        terminal: "t12",
        branch: "fix-cache",
        path: "/home/.herdr/worktrees/repo/fix-cache",
        title: "Fix the cache",
        error: null,
      }),
    ),
  ).toEqual({
    ok: true,
    terminal: "t12",
    branch: "fix-cache",
    path: "/home/.herdr/worktrees/repo/fix-cache",
    title: "Fix the cache",
  });

  expect(
    JSON.parse(
      formatWorktreeJsonOutcome({
        ok: false,
        terminal: null,
        branch: null,
        path: null,
        title: null,
        error: "Worktree allocation failed.",
      }),
    ),
  ).toEqual({
    ok: false,
    error: "Worktree allocation failed.",
  });
});
