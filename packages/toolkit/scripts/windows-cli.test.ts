import path from "node:path";
import { expect, test } from "vitest";
import {
  defaultAgentReporterPaths,
  readLocalSessionRecord,
} from "#lib/agent/state.ts";
import { useTempDirectories } from "#test/support/temp-directories.ts";

const makeHome = useTempDirectories("windows-agent-");

function invoke(home: string, file: string, args: string[], stdin = "") {
  return Bun.spawnSync(
    [process.execPath, path.join(import.meta.dir, file), ...args],
    {
      cwd: home,
      env: {
        ...Bun.env,
        HOME: home,
        USERPROFILE: home,
        HC_TERMINAL_ID: "ttest",
        AGENT_LAUNCH_ID: "current",
        LLM_GATEWAY_PROXY_URL: "http://127.0.0.1:9",
      },
      stdin: Buffer.from(stdin),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
}

test.each(["codex", "claude-code"])(
  "%s local hook persists the launch before returning and rejects malformed input",
  async (harness) => {
    const home = await makeHome();
    const args = ["agent", "identity-hook", harness, "--local-only"];
    const payload = JSON.stringify({ session_id: "session-1", cwd: home });
    const result = invoke(home, "windows-cli.ts", args, payload);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString().trim()).toBe("{}");
    const { sessionsDir } = defaultAgentReporterPaths(home);
    expect(await readLocalSessionRecord(sessionsDir, "ttest")).toMatchObject({
      agentKey: `${harness}:session-1`,
      cwd: home,
      launchId: "current",
      hcTerminal: "ttest",
    });
    const malformed = invoke(home, "windows-cli.ts", args, "private-payload");
    expect(malformed.exitCode).toBe(1);
    expect(malformed.stderr.toString()).not.toContain("private-payload");
  },
);

test("the Windows entry dispatches other commands to the full CLI", async () => {
  const result = invoke(await makeHome(), "windows-cli.ts", ["--version"]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain("toolkit ");
});

test("the launcher requires trust files and uses fresh launch and terminal identity", async () => {
  const home = await makeHome();
  const args = ["llm", "proxy", "env", "codex", "--format", "json"];
  const missing = invoke(home, "agent-launch.ts", args);
  expect(missing.exitCode).toBe(1);
  expect(missing.stdout.toString()).toBe("");
  expect(missing.stderr.toString()).toContain("sync-ca");
  await Bun.write(path.join(home, ".toolkit", "llm-gateway", "ca.pem"), "test");
  for (const launch of ["first", "second"]) {
    const result = invoke(home, "agent-launch.ts", [
      ...args,
      "--launch-id",
      launch,
      "--terminal-id",
      "t2",
    ]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(decodeURIComponent(result.stdout.toString())).toContain(
      `lid=${launch}.tid=t2.cli=codex`,
    );
  }
});
