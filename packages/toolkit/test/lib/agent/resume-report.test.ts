import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  encodeResumeFrame,
  isInteractiveLaunch,
  resolveAgy,
  resolveFromIdentityRecord,
  resolveGrok,
  resolveMuse,
  resumeArgv,
  runResumeReportLoop,
  supportsResume,
  type ResolveContext,
  type ResumeReportDeps,
} from "#lib/agent/resume-report.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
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
    expect(frame).toBe(`\u001B]7577;${body}:mac=${mac}\u001B\\`);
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
    ["cursor-agent", ["--resume", "abc-1"]],
  ])("%s goes through its agent-bin wrapper", (name, args) => {
    expect(resumeArgv(name, "abc-1", "/home/u")).toEqual([
      `/home/u/.local/share/agent-bin/${name}`,
      ...args,
    ]);
  });

  test("refuses unsupported harnesses and unsafe session ids", () => {
    expect(supportsResume("kimi")).toBe(false);
    expect(resumeArgv("kimi", "abc", "/h")).toBeNull();
    expect(resumeArgv("claude", "a b", "/h")).toBeNull();
    expect(resumeArgv("claude", "--x;rm", "/h")).toBeNull();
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
    const ctx = (launch: string): ResolveContext => ({
      home,
      cwd: "/w",
      env: { HC_TERMINAL_ID: "t5y", AGENT_LAUNCH_ID: launch },
    });
    expect(await resolveFromIdentityRecord(ctx("launch-a"))).toBe("s1");
    expect(await resolveFromIdentityRecord(ctx("launch-b"))).toBeNull();
    expect(
      await resolveFromIdentityRecord({ home, cwd: "/w", env: {} }),
    ).toBeNull();
  });

  test("agy reads the last conversation for the cwd", async () => {
    const home = await tempHome();
    await writeJson(
      path.join(home, ".gemini/antigravity-cli/cache/last_conversations.json"),
      { "/w/a": "conv-a", "/w/b": "conv-b" },
    );
    expect(await resolveAgy({ home, cwd: "/w/b", env: {} })).toBe("conv-b");
    expect(await resolveAgy({ home, cwd: "/w/none", env: {} })).toBeNull();
  });

  test("grok picks the newest root session and skips subagents", async () => {
    const home = await tempHome();
    const cwd = "/w/proj.x";
    const dir = path.join(home, ".grok/sessions", encodeURIComponent(cwd));
    const summary = (id: string, agentId: string, updatedAt: string) =>
      writeJson(path.join(dir, id, "summary.json"), {
        info: { id, cwd },
        agent_id: agentId,
        updated_at: updatedAt,
      });
    await summary("root-old", "ag1.aaa", "2026-12-01T00:00:00Z");
    await summary("root-new", "ag1.bbb", "2026-12-05T00:00:00Z");
    await summary("sub-newest", "sub-newest", "2026-12-09T00:00:00Z");
    expect(await resolveGrok({ home, cwd, env: {} })).toBe("root-new");
    expect(await resolveGrok({ home, cwd: "/w/other", env: {} })).toBeNull();
  });

  test("muse picks the newest root session for the workspace", async () => {
    const home = await tempHome();
    const file = path.join(home, ".local/share/muse/session-index.db");
    await mkdir(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.run(
      "CREATE TABLE sessions (session_id TEXT, workspace_root TEXT, msp_kind TEXT, updated_at_us INTEGER)",
    );
    const insert = db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)");
    insert.run("old", "/w", "root", 1);
    insert.run("new", "/w", "root", 5);
    insert.run("child", "/w", "child", 9);
    insert.run("elsewhere", "/x", "root", 9);
    db.close();
    expect(await resolveMuse({ home, cwd: "/w", env: {} })).toBe("new");
    expect(await resolveMuse({ home, cwd: "/none", env: {} })).toBeNull();
    expect(
      await resolveMuse({ home: "/nonexistent", cwd: "/w", env: {} }),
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
