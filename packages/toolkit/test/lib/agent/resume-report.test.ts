import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  explicitSessionId,
  isInteractiveLaunch,
  resumeArgv,
  supportsResume,
} from "#lib/agent/resume-command.ts";
import {
  chooseOwnSession,
  encodeResumeFrame,
  resolveAgy,
  resolveCodex,
  resolveFromIdentityRecord,
  resolveGrok,
  resolveMuse,
  resolveSession,
  runResumeReportLoop,
  type ResolveContext,
  type ResumeReportDeps,
} from "#lib/agent/resume-report.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  }
});

async function tempHome(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resume-report-"));
  tempDirs.push(dir);
  return dir;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await Bun.write(file, JSON.stringify(value));
}

function writeGrokSummary(input: {
  readonly home: string;
  readonly cwd: string;
  readonly id: string;
  readonly agentId: string;
  readonly createdAt: number;
}): Promise<void> {
  return writeJson(
    path.join(
      input.home,
      ".grok/sessions",
      encodeURIComponent(input.cwd),
      input.id,
      "summary.json",
    ),
    {
      info: { id: input.id, cwd: input.cwd },
      agent_id: input.agentId,
      created_at: new Date(input.createdAt).toISOString(),
    },
  );
}

describe("encodeResumeFrame", () => {
  test("matches the MAC computed independently with shasum", () => {
    // body: pid=7:time=1796800000:argv=b64(/abs/claude),b64(--resume),b64(abc):cwd=b64(/tmp)
    // mac:  printf '%s:%s' "$body" tok | shasum -a 256
    const frame = encodeResumeFrame({
      pid: 7,
      time: 1_796_800_000,
      argv: ["/abs/claude", "--resume", "abc"],
      cwd: "/tmp",
      token: "tok",
    });
    const body = [
      "pid=7",
      "time=1796800000",
      "argv=L2Ficy9jbGF1ZGU=,LS1yZXN1bWU=,YWJj",
      "cwd=L3RtcA==",
    ].join(":");
    const mac =
      "27c46296042001419fb7e2cace60549f806785a572ad5cda784824282bcaf3b3";
    expect(frame).toBe(`\u{1B}]7577;${body}:mac=${mac}\u{1B}\\`);
  });

  test("rejects values hc would refuse", () => {
    const base = { pid: 1, time: 1, argv: ["/bin/x"], token: "t" };
    expect(() => encodeResumeFrame({ ...base, pid: 0 })).toThrow("pid");
    expect(() => encodeResumeFrame({ ...base, argv: [] })).toThrow("argv");
    expect(() =>
      encodeResumeFrame({
        ...base,
        argv: Array.from({ length: 65 }, () => "a"),
      }),
    ).toThrow("argv");
    expect(() => encodeResumeFrame({ ...base, argv: ["-x"] })).toThrow(
      "start with -",
    );
    expect(() => encodeResumeFrame({ ...base, argv: ["bin/x"] })).toThrow(
      "absolute path or a bare name",
    );
    expect(() =>
      encodeResumeFrame({ ...base, argv: ["/bin/x", "a\nb"] }),
    ).toThrow("control");
    expect(() => encodeResumeFrame({ ...base, cwd: "relative" })).toThrow(
      "cwd",
    );
    expect(() => encodeResumeFrame({ ...base, token: "" })).toThrow("token");
    expect(() =>
      encodeResumeFrame({ ...base, argv: ["/bin/x", "a".repeat(9000)] }),
    ).toThrow("8192");
  });
});

describe("resumeArgv", () => {
  test.each([
    ["claude", ["--resume", "abc-1"]],
    ["codex", ["resume", "abc-1"]],
    ["agy", ["--resume", "abc-1"]],
    ["grok", ["--resume", "abc-1"]],
    ["muse", ["resume", "abc-1"]],
  ])("%s goes through its agent-bin wrapper", (name, args) => {
    expect(resumeArgv(name, "abc-1", "/home/u")).toEqual([
      `/home/u/.local/share/agent-bin/${name}`,
      ...args,
    ]);
  });

  test("refuses unsupported harnesses and unsafe session ids", () => {
    expect(supportsResume("unknown-agent")).toBe(false);
    expect(resumeArgv("unknown-agent", "abc", "/h")).toBeNull();
    expect(resumeArgv("claude", "a b", "/h")).toBeNull();
    expect(resumeArgv("claude", "--x;rm", "/h")).toBeNull();
    expect(resumeArgv("codex", "--last", "/h")).toBeNull();
  });

  test("recovers via the PowerShell profile and retains safe mode", () => {
    const home = String.raw`C:\Users\u`;
    expect(resumeArgv("codex", "abc-1", home, { safeMode: true })).toEqual([
      "pwsh.exe",
      "-NoLogo",
      "-Command",
      "agent-safe codex resume 'abc-1'; exit $LASTEXITCODE",
    ]);
    expect(resumeArgv("claude", "01", home, { safeMode: false })?.[3]).toBe(
      "claude --resume '01'; exit $LASTEXITCODE",
    );
    expect(
      resumeArgv("codex", "abc';whoami", home, { safeMode: true }),
    ).toBeNull();
  });
});

describe("isInteractiveLaunch", () => {
  test("skips one-shot and administrative launches", () => {
    expect(isInteractiveLaunch([])).toBe(true);
    expect(isInteractiveLaunch(["--resume", "abc"])).toBe(true);
    expect(isInteractiveLaunch(["fix the exec bug"])).toBe(true);
    expect(isInteractiveLaunch(["exec", "do it"])).toBe(false);
    expect(isInteractiveLaunch(["-p", "hi"])).toBe(false);
    expect(isInteractiveLaunch(["--print"])).toBe(false);
    expect(isInteractiveLaunch(["--version"])).toBe(false);
    expect(isInteractiveLaunch(["mcp", "list"])).toBe(false);
  });
});

const START_MS = 1_796_800_000_000;

function historyLine(
  workspace: string,
  conversationId: string,
  timestamp: number,
): string {
  return JSON.stringify({ display: "x", workspace, conversationId, timestamp });
}

function goTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").replace("Z", "+00:00");
}

function ctxFor(
  home: string,
  cwd: string,
  extra: Partial<ResolveContext> = {},
): ResolveContext {
  return {
    home,
    cwd,
    env: {},
    startedAtMs: START_MS,
    explicitId: null,
    ...extra,
  };
}

describe("explicitSessionId", () => {
  test("reads the conversation a launch line names", () => {
    expect(explicitSessionId("claude", ["--resume", "abc-1"])).toBe("abc-1");
    expect(explicitSessionId("agy", ["-r", "abc-1"])).toBe("abc-1");
    expect(explicitSessionId("agy", ["--conversation", "abc-1"])).toBe("abc-1");
    expect(explicitSessionId("agy", ["--conversation=abc-1"])).toBe("abc-1");
    expect(explicitSessionId("grok", ["--resume=abc-1"])).toBe("abc-1");
    expect(explicitSessionId("codex", ["resume", "abc-1"])).toBe("abc-1");
    expect(explicitSessionId("muse", ["resume", "abc-1"])).toBe("abc-1");
  });

  test("finds the resume verb behind the wrapper's default flags", () => {
    const flags = ["--no-daemon", "-c", 'tui.theme="catppuccin-mocha"'];
    expect(explicitSessionId("codex", [...flags, "resume", "abc-1"])).toBe(
      "abc-1",
    );
    expect(explicitSessionId("codex", [...flags])).toBeNull();
  });

  test("ignores flags, prompts, and other harness shapes", () => {
    expect(explicitSessionId("codex", ["resume", "--last"])).toBeNull();
    expect(explicitSessionId("claude", ["--resume"])).toBeNull();
    expect(explicitSessionId("claude", ["--resume", "-x"])).toBeNull();
    expect(explicitSessionId("claude", ["fix the bug"])).toBeNull();
    expect(explicitSessionId("codex", ["--resume", "abc-1"])).toBeNull();
  });
});

describe("chooseOwnSession", () => {
  const ctx = ctxFor("/h", "/w");
  test("claims a single new conversation, never a guess among several", () => {
    expect(chooseOwnSession(["a"], ctx)).toBe("a");
    expect(chooseOwnSession(["a", "a"], ctx)).toBe("a");
    expect(chooseOwnSession([], ctx)).toBeNull();
    expect(chooseOwnSession(["a", "b"], ctx)).toBeNull();
  });

  test("falls back to the conversation the launch line named", () => {
    const named = ctxFor("/h", "/w", { explicitId: "named" });
    expect(chooseOwnSession([], named)).toBe("named");
    expect(chooseOwnSession(["a", "b"], named)).toBe("named");
    expect(chooseOwnSession(["a"], named)).toBe("a");
  });
});

describe("session resolvers", () => {
  test("identity record needs the matching launch id", async () => {
    const home = await tempHome();
    const record = {
      agentKey: "claude-code:s1",
      harness: "claude-code",
      sessionId: "s1",
      launchId: "launch-a",
    };
    await writeJson(
      path.join(home, ".local/state/agent-reporter/sessions/t5y.json"),
      record,
    );
    const ctx = (launch: string): ResolveContext =>
      ctxFor(home, "/w", {
        env: { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: launch },
      });
    expect(await resolveFromIdentityRecord(ctx("launch-a"))).toBe("s1");
    expect(await resolveFromIdentityRecord(ctx("launch-b"))).toBeNull();
    expect(await resolveFromIdentityRecord(ctxFor(home, "/w"))).toBeNull();
  });

  test("agy claims the one conversation created since it started", async () => {
    const home = await tempHome();
    await mkdir(path.join(home, ".gemini/antigravity-cli"), {
      recursive: true,
    });
    await Bun.write(
      path.join(home, ".gemini/antigravity-cli/history.jsonl"),
      [
        historyLine("/w/a", "before-start", START_MS - 5000),
        historyLine("/w/a", "mine", START_MS + 1000),
        historyLine("/w/a", "mine", START_MS + 9000),
        historyLine("/w/b", "elsewhere", START_MS + 2000),
        "{not json",
      ].join("\n"),
    );
    expect(await resolveAgy(ctxFor(home, "/w/a"))).toBe("mine");
    expect(await resolveAgy(ctxFor(home, "/w/none"))).toBeNull();
  });

  test("agy never guesses when two conversations share the cwd", async () => {
    const home = await tempHome();
    await mkdir(path.join(home, ".gemini/antigravity-cli"), {
      recursive: true,
    });
    await Bun.write(
      path.join(home, ".gemini/antigravity-cli/history.jsonl"),
      [
        historyLine("/w", "first", START_MS + 1000),
        historyLine("/w", "second", START_MS + 2000),
      ].join("\n"),
    );
    expect(await resolveAgy(ctxFor(home, "/w"))).toBeNull();
    expect(await resolveAgy(ctxFor(home, "/w", { explicitId: "first" }))).toBe(
      "first",
    );
  });

  test("grok claims its own root session and skips subagents and older ones", async () => {
    const home = await tempHome();
    const cwd = "/w/proj.x";
    const dir = path.join(home, ".grok/sessions", encodeURIComponent(cwd));
    const summary = (id: string, agentId: string, createdAt: number) =>
      writeJson(path.join(dir, id, "summary.json"), {
        info: { id, cwd },
        agent_id: agentId,
        created_at: new Date(createdAt).toISOString(),
      });
    await summary("older-root", "ag1.aaa", START_MS - 60_000);
    await summary("mine", "ag1.bbb", START_MS + 1000);
    await summary("subagent", "subagent", START_MS + 2000);
    expect(await resolveGrok(ctxFor(home, cwd))).toBe("mine");
    expect(await resolveGrok(ctxFor(home, "/w/other"))).toBeNull();
    await summary("second-root", "ag1.ccc", START_MS + 3000);
    expect(await resolveGrok(ctxFor(home, cwd))).toBeNull();
  });

  test("muse claims its own root session and never guesses between two", async () => {
    const home = await tempHome();
    const file = path.join(home, ".local/share/muse/session-index.db");
    await mkdir(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.run(
      "CREATE TABLE sessions (session_id TEXT, workspace_root TEXT, msp_kind TEXT, created_at_us INTEGER)",
    );
    const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)");
    insert.run("older", "/w", "root", (START_MS - 60_000) * 1000);
    insert.run("mine", "/w", "root", (START_MS + 1000) * 1000);
    insert.run("child", "/w", "child", (START_MS + 2000) * 1000);
    insert.run("elsewhere", "/x", "root", (START_MS + 2000) * 1000);
    expect(await resolveMuse(ctxFor(home, "/w"))).toBe("mine");
    expect(await resolveMuse(ctxFor(home, "/none"))).toBeNull();
    expect(await resolveMuse(ctxFor("/nonexistent", "/w"))).toBeNull();
    insert.run("another", "/w", "root", (START_MS + 3000) * 1000);
    db.close(true);
    expect(await resolveMuse(ctxFor(home, "/w"))).toBeNull();
    expect(await resolveMuse(ctxFor(home, "/w", { explicitId: "mine" }))).toBe(
      "mine",
    );
  });

  test("codex claims its own root thread without the identity hook", async () => {
    const home = await tempHome();
    const file = path.join(home, ".codex/state_5.sqlite");
    await mkdir(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.run(
      "CREATE TABLE threads (id TEXT, cwd TEXT, source TEXT, archived INTEGER, created_at_ms INTEGER)",
    );
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?)");
    const subagent = '{"subagent":{"thread_spawn":{}}}';
    insert.run("older", "/w", "cli", 0, START_MS - 60_000);
    insert.run("mine", "/w", "cli", 0, START_MS + 1000);
    insert.run("sub", "/w", subagent, 0, START_MS + 2000);
    insert.run("gone", "/w", "cli", 1, START_MS + 2000);
    insert.run("elsewhere", "/x", "cli", 0, START_MS + 2000);
    expect(await resolveCodex(ctxFor(home, "/w"))).toBe("mine");
    expect(await resolveCodex(ctxFor(home, "/none"))).toBeNull();
    expect(await resolveCodex(ctxFor("/nonexistent", "/w"))).toBeNull();
    const winCwd = String.raw`C:\Users\Jerred\.herdr\worktrees\monorepo\audit-llm`;
    insert.run("win-codex", `\\\\?\\${winCwd}`, "cli", 0, START_MS + 2500);
    expect(await resolveCodex(ctxFor(home, winCwd))).toBe("win-codex");
    insert.run("another", "/w", "cli", 0, START_MS + 3000);
    db.close(true);
    expect(await resolveCodex(ctxFor(home, "/w"))).toBeNull();
    expect(await resolveCodex(ctxFor(home, "/w", { explicitId: "mine" }))).toBe(
      "mine",
    );
  });

  test("codex prefers the identity hook's record when it exists", async () => {
    const home = await tempHome();
    await writeJson(
      path.join(home, ".local/state/agent-reporter/sessions/t9.json"),
      {
        agentKey: "codex:from-hook",
        harness: "codex",
        sessionId: "from-hook",
        launchId: "L1",
      },
    );
    const env = { HC_TERMINAL_ID: "t9", AGENT_LAUNCH_ID: "L1" };
    expect(await resolveCodex(ctxFor(home, "/w", { env }))).toBe("from-hook");
  });
});

describe("antigravity usage, summaries, and Windows path resolution", () => {
  test("agy claims launch-bound usage snapshots over store fallbacks", async () => {
    const home = await tempHome();
    await writeJson(
      path.join(home, ".local/state/agent-reporter/usage/t172.json"),
      {
        launchId: "launch-a",
        session: { provider: "antigravity", sessionId: "from-usage" },
      },
    );
    await mkdir(path.join(home, ".gemini/antigravity-cli"), {
      recursive: true,
    });
    await Bun.write(
      path.join(home, ".gemini/antigravity-cli/history.jsonl"),
      [
        historyLine("/w", "first", START_MS + 1000),
        historyLine("/w", "second", START_MS + 2000),
      ].join("\n"),
    );
    const matching = ctxFor(home, "/w", {
      env: { HC_TERMINAL_ID: "t172", AGENT_LAUNCH_ID: "launch-a" },
    });
    const wrongLaunch = ctxFor(home, "/w", {
      env: { HC_TERMINAL_ID: "t172", AGENT_LAUNCH_ID: "launch-b" },
    });
    expect(await resolveAgy(matching)).toBe("from-usage");
    expect(await resolveAgy(wrongLaunch)).toBeNull();
  });

  test("agy discovers -i and Windows sessions from conversation_summaries.db", async () => {
    const home = await tempHome();
    const dbFile = path.join(
      home,
      ".gemini/antigravity-cli/conversation_summaries.db",
    );
    await mkdir(path.dirname(dbFile), { recursive: true });
    const db = new Database(dbFile);
    db.run(
      "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT NOT NULL, last_modified_time TEXT NOT NULL, last_user_input_time TEXT NOT NULL, parent_conversation_id TEXT NOT NULL DEFAULT '', nesting_depth INTEGER NOT NULL DEFAULT 0)",
    );
    const insert = db.prepare(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)",
    );
    insert.run(
      "older-root",
      JSON.stringify(["file:///w/a"]),
      goTimestamp(START_MS - 10_000),
      goTimestamp(START_MS - 20_000),
      "",
      0,
    );
    insert.run(
      "prompt-i-session",
      JSON.stringify(["file:///w/a"]),
      goTimestamp(START_MS + 5000),
      goTimestamp(START_MS + 1000),
      "",
      0,
    );
    insert.run(
      "subagent-session",
      JSON.stringify(["file:///w/a"]),
      goTimestamp(START_MS + 6000),
      "0001-01-01 00:00:00+00:00",
      "prompt-i-session",
      1,
    );
    insert.run(
      "zero-input-row",
      JSON.stringify(["file:///w/a"]),
      goTimestamp(START_MS + 6000),
      "0001-01-01 00:00:00+00:00",
      "",
      0,
    );
    insert.run(
      "win-session",
      JSON.stringify([
        "file:///C:/Users/Jerred/.herdr/worktrees/monorepo/audit-llm",
      ]),
      goTimestamp(START_MS + 4000),
      goTimestamp(START_MS + 2000),
      "",
      0,
    );
    expect(await resolveAgy(ctxFor(home, "/w/a"))).toBe("prompt-i-session");
    expect(
      await resolveAgy(
        ctxFor(
          home,
          String.raw`C:\Users\Jerred\.herdr\worktrees\monorepo\audit-llm`,
        ),
      ),
    ).toBe("win-session");
    // Ambiguous active DB sessions do not guess or fall through to history.jsonl.
    insert.run(
      "second-active",
      JSON.stringify(["file:///w/a"]),
      goTimestamp(START_MS + 7000),
      goTimestamp(START_MS + 3000),
      "",
      0,
    );
    db.close(true);
    await Bun.write(
      path.join(home, ".gemini/antigravity-cli/history.jsonl"),
      historyLine("/w/a", "from-history", START_MS + 1000),
    );
    expect(await resolveAgy(ctxFor(home, "/w/a"))).toBeNull();
    expect(
      await resolveAgy(ctxFor(home, "/w/a", { explicitId: "named" })),
    ).toBe("named");
  });

  test("agy history.jsonl fallback matches Windows backslash paths", async () => {
    const home = await tempHome();
    const winCwd = String.raw`C:\Users\Jerred\.herdr\worktrees\monorepo\audit-llm`;
    await mkdir(path.join(home, ".gemini/antigravity-cli"), {
      recursive: true,
    });
    await Bun.write(
      path.join(home, ".gemini/antigravity-cli/history.jsonl"),
      historyLine(winCwd, "win-history", START_MS + 1000),
    );
    expect(await resolveAgy(ctxFor(home, winCwd))).toBe("win-history");
  });
});

describe("hook and pid resume registration", () => {
  test("an identity file matches this terminal and launch", async () => {
    const home = await tempHome();
    const sessions = path.join(home, ".local/state/agent-reporter/sessions");
    const record = {
      agentKey: "claude-code:s1",
      harness: "claude-code",
      sessionId: "s1",
      launchId: "launch-a",
      hcTerminal: "t5y",
    };
    await writeJson(
      path.join(sessions, "identity-claude-code-s1.json"),
      record,
    );
    await writeJson(
      path.join(sessions, "identity-claude-code-s1-again.json"),
      record,
    );
    await writeJson(path.join(sessions, "t5y.json"), {
      ...record,
      sessionId: "stale",
      launchId: "old-launch",
    });
    const env = { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: "launch-a" };
    expect(await resolveFromIdentityRecord(ctxFor(home, "/w", { env }))).toBe(
      "s1",
    );
    expect(
      await resolveFromIdentityRecord(
        ctxFor(home, "/w", {
          env: { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: "launch-b" },
        }),
      ),
    ).toBeNull();
    expect(
      await resolveFromIdentityRecord(
        ctxFor(home, "/w", {
          env: { HC_TERMINAL_ID: "t9", AGENT_LAUNCH_ID: "launch-a" },
        }),
      ),
    ).toBeNull();
  });

  test("the terminal file wins when its launch id matches", async () => {
    const home = await tempHome();
    const sessions = path.join(home, ".local/state/agent-reporter/sessions");
    const env = { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: "launch-a" };
    await writeJson(path.join(sessions, "t5y.json"), {
      agentKey: "claude-code:from-terminal",
      harness: "claude-code",
      sessionId: "from-terminal",
      launchId: "launch-a",
    });
    await writeJson(path.join(sessions, "identity-claude-code-other.json"), {
      agentKey: "claude-code:from-identity",
      harness: "claude-code",
      sessionId: "from-identity",
      launchId: "launch-a",
      hcTerminal: "t5y",
    });
    expect(await resolveFromIdentityRecord(ctxFor(home, "/w", { env }))).toBe(
      "from-terminal",
    );
  });

  test("several identity files for one launch are not a guess", async () => {
    const home = await tempHome();
    const sessions = path.join(home, ".local/state/agent-reporter/sessions");
    const env = { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: "launch-a" };
    for (const sessionId of ["s1", "s2"]) {
      await writeJson(
        path.join(sessions, `identity-claude-code-${sessionId}.json`),
        {
          agentKey: `claude-code:${sessionId}`,
          harness: "claude-code",
          sessionId,
          launchId: "launch-a",
          hcTerminal: "t5y",
        },
      );
    }
    const ctx = ctxFor(home, "/w", { env, explicitId: "s1" });
    expect(await resolveFromIdentityRecord(ctx)).toBeNull();
    expect(await resolveSession("claude", ctx)).toBeNull();
  });

  test("claude keeps --resume until a matching record exists", async () => {
    const home = await tempHome();
    const named = ctxFor(home, "/w", { explicitId: "named" });
    expect(await resolveSession("claude", named)).toBe("named");
    expect(await resolveSession("cursor-agent", named)).toBeNull();
    await writeJson(
      path.join(
        home,
        ".local/state/agent-reporter/sessions/identity-claude-code-live.json",
      ),
      {
        agentKey: "claude-code:live",
        harness: "claude-code",
        sessionId: "live",
        launchId: "launch-a",
        hcTerminal: "t5y",
      },
    );
    expect(
      await resolveSession(
        "claude",
        ctxFor(home, "/w", {
          explicitId: "named",
          env: { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: "launch-a" },
        }),
      ),
    ).toBe("live");
  });

  test("grok claims the active session for its pid", async () => {
    const home = await tempHome();
    const cwd = "/w/proj.x";
    await writeJson(path.join(home, ".grok/active_sessions.json"), [
      { session_id: "other", pid: 9, cwd: "/elsewhere" },
      { session_id: "mine", pid: 42, cwd },
    ]);
    await writeGrokSummary({
      home,
      cwd,
      id: "from-summary",
      agentId: "ag1.other",
      createdAt: START_MS + 1000,
    });
    expect(await resolveGrok(ctxFor(home, cwd, { pid: 42 }))).toBe("mine");
    expect(
      await resolveGrok(ctxFor(home, cwd, { pid: 42, explicitId: "old" })),
    ).toBe("mine");
    expect(await resolveGrok(ctxFor(home, cwd, { pid: 7 }))).toBe(
      "from-summary",
    );
  });

  test("grok does not guess when one pid lists two sessions", async () => {
    const home = await tempHome();
    const cwd = "/w/proj.x";
    await writeJson(path.join(home, ".grok/active_sessions.json"), [
      { session_id: "a", pid: 42 },
      { session_id: "b", pid: 42 },
    ]);
    await writeGrokSummary({
      home,
      cwd,
      id: "from-summary",
      agentId: "ag1.other",
      createdAt: START_MS + 1000,
    });
    expect(
      await resolveGrok(
        ctxFor(home, cwd, { pid: 42, explicitId: "from-summary" }),
      ),
    ).toBeNull();
  });
});

function harness(sessionIds: (string | null)[]) {
  let nowMs = 1_796_800_000_000;
  let alive = sessionIds.length;
  const frames: string[] = [];
  const logs: string[] = [];
  const deps: ResumeReportDeps = {
    nowMs: () => nowMs,
    sleep: (ms) => {
      nowMs += ms;
      return Promise.resolve();
    },
    isAlive: () => {
      alive -= 1;
      return alive >= 0;
    },
    resolve: () => Promise.resolve(sessionIds.shift() ?? null),
    emit: (frame) => {
      frames.push(frame);
      return Promise.resolve();
    },
    log: (message) => {
      logs.push(message);
      return Promise.resolve();
    },
  };
  return { deps, frames, logs };
}
describe("runResumeReportLoop", () => {
  const options = {
    pid: 42,
    wrapperName: "claude",
    home: "/home/u",
    cwd: "/w",
    token: "tok",
    pollMs: 5000,
    refreshMs: 600_000,
  };

  test("reports once per conversation and again when it changes", async () => {
    const { deps, frames, logs } = harness([null, "s1", "s1", "s1", "s2"]);
    await runResumeReportLoop(options, deps);
    expect(frames).toHaveLength(2);
    expect(frames[0]).toContain(
      `argv=${Buffer.from("/home/u/.local/share/agent-bin/claude").toString("base64")},${Buffer.from("--resume").toString("base64")},${Buffer.from("s1").toString("base64")}`,
    );
    expect(frames[1]).toContain(Buffer.from("s2").toString("base64"));
    expect(logs).toEqual(["reported claude s1", "reported claude s2"]);
  });

  test("refreshes an unchanged record after the refresh interval", async () => {
    const { deps, frames } = harness(Array.from({ length: 5 }, () => "s1"));
    await runResumeReportLoop({ ...options, refreshMs: 10_000 }, deps);
    // t=0 emit, t=5s skip, t=10s emit, t=15s skip, t=20s emit
    expect(frames).toHaveLength(3);
  });

  test("logs a persistent emit failure once, then recovers", async () => {
    const { deps, logs } = harness(["s1", "s1", "s1"]);
    let failures = 2;
    const emitted: string[] = [];
    await runResumeReportLoop(options, {
      ...deps,
      emit: (frame) => {
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new Error("no tty"));
        }
        emitted.push(frame);
        return Promise.resolve();
      },
    });
    expect(logs).toEqual(["failed to report: no tty", "reported claude s1"]);
    expect(emitted).toHaveLength(1);
  });

  test("never writes the token into frames or logs", async () => {
    const { deps, frames, logs } = harness(["s1"]);
    await runResumeReportLoop(
      { ...options, token: "super-secret-token" },
      deps,
    );
    expect(frames.join("") + logs.join("")).not.toContain("super-secret-token");
  });

  test("stops immediately when the agent is already gone", async () => {
    const { deps, frames } = harness([]);
    await runResumeReportLoop(options, deps);
    expect(frames).toEqual([]);
  });
});
