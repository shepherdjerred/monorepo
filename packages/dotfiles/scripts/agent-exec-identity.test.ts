import { afterEach, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

const temporaryDirectories: string[] = [];
const agentExecPath = path.resolve(
  import.meta.dir,
  "../dot_local/share/agent-bin/executable_agent-exec",
);

const LowercaseUuidSchema = z
  .string()
  .regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u);

const ChildReportSchema = z.object({
  args: z.array(z.string()),
  env: z.record(z.string(), z.string().nullable()),
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const inspectedKeys = [
  "AGENT_CLI",
  "AI_AGENT",
  "AGENT_LAUNCH_ID",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "GROK_MEMORY",
  "AGENT_EFFORT",
  "AGENT_HARNESS_VERSION",
  "GIT_CONFIG_GLOBAL",
  "GH_CONFIG_DIR",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "CODEX_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "XAI_API_KEY",
  "GROK_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_API_KEY",
  "CURSOR_API_KEY",
  "OP_SERVICE_ACCOUNT_TOKEN",
] as const;

type HarnessOptions = {
  readonly versionOutput?: string;
  readonly versionExitCode?: number;
};

async function createHarness(cliName: string, options: HarnessOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "agent-exec-identity-"));
  temporaryDirectories.push(root);
  const homeDir = path.join(root, "home");
  const wrapperDir = path.join(root, "wrapper");
  const binDir = path.join(root, "bin");
  const versionCounterPath = path.join(root, "version-calls.txt");
  await Promise.all([
    mkdir(homeDir, { recursive: true }),
    mkdir(wrapperDir, { recursive: true }),
    mkdir(binDir, { recursive: true }),
  ]);

  const copiedAgentExec = path.join(wrapperDir, "agent-exec");
  await Bun.write(copiedAgentExec, await Bun.file(agentExecPath).text());
  await chmod(copiedAgentExec, 0o755);

  // A wrapper sibling of the same name in wrapperDir must be skipped so the
  // real binary in binDir is executed instead of recursing.
  const wrapperSibling = path.join(wrapperDir, cliName);
  await Bun.write(wrapperSibling, "#!/bin/sh\nexit 99\n");
  await chmod(wrapperSibling, 0o755);

  const dummyBinary = path.join(binDir, cliName);
  const bunPath = Bun.which("bun") ?? process.execPath;
  const inspectorScript = path.join(root, "inspect.mjs");
  const versionOutput = options.versionOutput ?? `${cliName} 1.2.3`;
  const versionExitCode = options.versionExitCode ?? 0;
  await Bun.write(
    inspectorScript,
    [
      'import { appendFileSync } from "node:fs";',
      "if (process.argv[2] === '--version') {",
      `  appendFileSync(${JSON.stringify(versionCounterPath)}, "call\\n");`,
      `  process.stdout.write(${JSON.stringify(`${versionOutput}\n`)});`,
      `  process.exit(${String(versionExitCode)});`,
      "}",
      `const keys = ${JSON.stringify(inspectedKeys)};`,
      "const env = Object.fromEntries(keys.map((key) => [key, process.env[key] ?? null]));",
      "process.stdout.write(JSON.stringify({ args: process.argv.slice(2), env }));",
      "",
    ].join("\n"),
  );
  await Bun.write(
    dummyBinary,
    `#!/bin/sh\nexec "${bunPath}" "${inspectorScript}" "$@"\n`,
  );
  await chmod(dummyBinary, 0o755);

  const systemPath = [
    wrapperDir,
    binDir,
    "/usr/bin",
    "/bin",
    path.dirname(bunPath),
  ].join(":");

  return {
    homeDir,
    dummyBinary,
    versionCounterPath,
    async versionCalls(): Promise<number> {
      try {
        const text = await readFile(versionCounterPath, "utf8");
        return text.trim() === "" ? 0 : text.trim().split("\n").length;
      } catch {
        return 0;
      }
    },
    run(
      extraEnv: Record<string, string> = {},
      userArgs: readonly string[] = ["hello"],
    ) {
      const result = Bun.spawnSync(
        ["/bin/sh", copiedAgentExec, cliName, "--auto", "--", ...userArgs],
        {
          env: {
            ...Bun.env,
            HOME: homeDir,
            PATH: systemPath,
            AGENT_EFFORT: "",
            AGENT_HARNESS_VERSION: "",
            OPENAI_API_KEY: "sk-openai-secret",
            ANTHROPIC_API_KEY: "sk-anthropic-secret",
            CODEX_API_KEY: "sk-codex-secret",
            GEMINI_API_KEY: "sk-gemini-secret",
            GOOGLE_API_KEY: "sk-google-secret",
            XAI_API_KEY: "sk-xai-secret",
            GROK_API_KEY: "sk-grok-secret",
            MOONSHOT_API_KEY: "sk-moonshot-secret",
            KIMI_API_KEY: "sk-kimi-secret",
            CURSOR_API_KEY: "sk-cursor-secret",
            OP_SERVICE_ACCOUNT_TOKEN: "ops-secret",
            ...extraEnv,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `agent-exec exited ${String(result.exitCode)}: ${new TextDecoder().decode(result.stderr)}`,
        );
      }
      return ChildReportSchema.parse(
        JSON.parse(new TextDecoder().decode(result.stdout)),
      );
    },
  };
}

test("exports agent identity, fresh lowercase launch UUIDs, and scrubs API keys and stale GH_CONFIG_DIR", async () => {
  const harness = await createHarness("kimi");
  const first = harness.run({
    AGENT_LAUNCH_ID: "stale-parent-uuid",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0",
    GROK_MEMORY: "1",
    GH_CONFIG_DIR: "/stale/gh-agent",
  });
  const second = harness.run();

  expect(first.args).toEqual(["--auto", "hello"]);
  expect(first.env["AGENT_CLI"]).toBe("kimi");
  expect(first.env["AI_AGENT"]).toBe("kimi");
  expect(first.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBe("1");
  expect(first.env["GROK_MEMORY"]).toBe("0");
  expect(first.env["GIT_CONFIG_GLOBAL"]).toBe(
    `${harness.homeDir}/.config/agent/gitconfig`,
  );
  expect(first.env["GH_CONFIG_DIR"]).toBeNull();

  const firstId = LowercaseUuidSchema.parse(first.env["AGENT_LAUNCH_ID"]);
  const secondId = LowercaseUuidSchema.parse(second.env["AGENT_LAUNCH_ID"]);
  expect(firstId).not.toBe("stale-parent-uuid");
  expect(secondId).not.toBe(firstId);

  for (const scrubbed of [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "CODEX_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "XAI_API_KEY",
    "GROK_API_KEY",
    "MOONSHOT_API_KEY",
    "KIMI_API_KEY",
    "CURSOR_API_KEY",
    "OP_SERVICE_ACCOUNT_TOKEN",
  ]) {
    expect(first.env[scrubbed]).toBeNull();
  }
});

test("parses AGENT_EFFORT from CLI args when unset and preserves explicit AGENT_EFFORT", async () => {
  const harness = await createHarness("claude");

  expect(
    harness.run({}, ["--effort", "high", "hello"]).env["AGENT_EFFORT"],
  ).toBe("high");
  expect(harness.run({}, ["--effort=max", "hello"]).env["AGENT_EFFORT"]).toBe(
    "max",
  );
  expect(
    harness.run({}, ["-c", 'model_reasoning_effort="xhigh"', "hello"]).env[
      "AGENT_EFFORT"
    ],
  ).toBe("xhigh");
  expect(
    harness.run({}, ["-c", "model_reasoning_effort=medium", "hello"]).env[
      "AGENT_EFFORT"
    ],
  ).toBe("medium");
  expect(
    harness.run({ AGENT_EFFORT: "low" }, ["--effort", "max"]).env[
      "AGENT_EFFORT"
    ],
  ).toBe("low");
  expect(harness.run({}, ["--", "--effort", "high"]).env["AGENT_EFFORT"]).toBe(
    "",
  );
});

test("caches AGENT_HARNESS_VERSION by binary mtime and never fails launch when --version errors", async () => {
  const harness = await createHarness("codex", {
    versionOutput: "codex-cli 0.172.0",
  });

  const first = harness.run();
  expect(first.env["AGENT_HARNESS_VERSION"]).toBe("codex-cli 0.172.0");
  expect(await harness.versionCalls()).toBe(1);

  const cacheFile = path.join(
    harness.homeDir,
    ".cache/agent-bin/versions/codex",
  );
  expect(await Bun.file(cacheFile).exists()).toBe(true);

  // Second launch with unchanged binary mtime hits cache without re-running --version.
  const second = harness.run();
  expect(second.env["AGENT_HARNESS_VERSION"]).toBe("codex-cli 0.172.0");
  expect(await harness.versionCalls()).toBe(1);

  // Bumping the binary mtime refreshes the cached version.
  const future = new Date(Date.now() + 60_000);
  await utimes(harness.dummyBinary, future, future);
  const third = harness.run();
  expect(third.env["AGENT_HARNESS_VERSION"]).toBe("codex-cli 0.172.0");
  expect(await harness.versionCalls()).toBe(2);

  // Explicit AGENT_HARNESS_VERSION bypasses probing.
  const explicit = harness.run({ AGENT_HARNESS_VERSION: "custom-9.9.9" });
  expect(explicit.env["AGENT_HARNESS_VERSION"]).toBe("custom-9.9.9");
  expect(await harness.versionCalls()).toBe(2);

  // A failing --version probe never blocks launch.
  const failing = await createHarness("broken", {
    versionOutput: "fatal error",
    versionExitCode: 1,
  });
  const failingRun = failing.run();
  expect(failingRun.args).toEqual(["--auto", "hello"]);
  expect(failingRun.env["AGENT_HARNESS_VERSION"]).toBe("");
});

test("harness hook configs wire toolkit agent identity-hook without breaking Codex theme restart", async () => {
  const dotfilesRoot = path.resolve(import.meta.dir, "..");

  const claudeSettings = z
    .object({
      hooks: z.object({
        SessionStart: z.array(
          z.object({
            hooks: z.array(
              z.object({ command: z.string(), timeout: z.number() }),
            ),
          }),
        ),
        SessionEnd: z.array(
          z.object({
            hooks: z.array(
              z.object({ command: z.string(), timeout: z.number() }),
            ),
          }),
        ),
      }),
    })
    .parse(
      await Bun.file(
        path.join(dotfilesRoot, "claude-managed/managed-settings.json"),
      ).json(),
    );
  expect(claudeSettings.hooks.SessionStart[0]?.hooks[0]?.command).toContain(
    "toolkit agent identity-hook claude-code",
  );
  expect(claudeSettings.hooks.SessionEnd[0]?.hooks[0]?.command).toContain(
    "toolkit agent identity-hook claude-code",
  );

  const cursorHooks = z
    .object({
      hooks: z.object({
        preToolUse: z.array(
          z.object({ command: z.string(), matcher: z.string().optional() }),
        ),
        sessionEnd: z.array(z.object({ command: z.string() })),
      }),
    })
    .parse(
      await Bun.file(
        path.join(dotfilesRoot, "private_dot_cursor/hooks.json.tmpl"),
      ).json(),
    );
  expect(
    cursorHooks.hooks.preToolUse.some(
      (entry) =>
        entry.matcher === "Shell" &&
        entry.command.includes("toolkit agent identity-hook cursor"),
    ),
  ).toBe(true);
  expect(
    cursorHooks.hooks.sessionEnd.some((entry) =>
      entry.command.includes("toolkit agent identity-hook cursor"),
    ),
  ).toBe(true);

  const codexConfig = z
    .object({
      hooks: z.object({
        SessionStart: z.array(
          z.object({
            hooks: z.array(
              z.object({ command: z.string(), timeout: z.number() }),
            ),
          }),
        ),
        UserPromptSubmit: z.array(
          z.object({
            hooks: z.array(
              z.object({ command: z.string(), timeout: z.number() }),
            ),
          }),
        ),
      }),
    })
    .parse(
      Bun.TOML.parse(
        await Bun.file(
          path.join(dotfilesRoot, "private_dot_codex/private_config.toml"),
        ).text(),
      ),
    );
  const codexStartCommands =
    codexConfig.hooks.SessionStart[0]?.hooks.map((h) => h.command) ?? [];
  expect(codexStartCommands).toContain(
    'bun "$HOME/bin/codex_theme_restart_identity.ts"',
  );
  expect(
    codexStartCommands.some((command) =>
      command.includes("toolkit agent identity-hook codex"),
    ),
  ).toBe(true);
  expect(
    codexConfig.hooks.UserPromptSubmit[0]?.hooks.some((h) =>
      h.command.includes("codex_theme_restart_identity.ts"),
    ),
  ).toBe(true);
});

async function waitForFile(file: string): Promise<string | null> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      return await readFile(file, "utf8");
    } catch {
      await Bun.sleep(50);
    }
  }
  return null;
}

async function installFakeToolkit(harness: {
  readonly dummyBinary: string;
}): Promise<string> {
  const reportFile = path.join(
    path.dirname(harness.dummyBinary),
    "resume-report-args.txt",
  );
  const fakeToolkit = path.join(path.dirname(harness.dummyBinary), "toolkit");
  await Bun.write(
    fakeToolkit,
    `#!/bin/sh\nprintf '%s\\n' "$*" > "${reportFile}"\n`,
  );
  await chmod(fakeToolkit, 0o755);
  return reportFile;
}

test("agent-exec starts the resume reporter for the agent's own pid inside a Herdr terminal", async () => {
  const harness = await createHarness("claude");
  const reportFile = await installFakeToolkit(harness);
  const run = harness.run(
    { HC_TERMINAL_ID: "t5y", OSC7577_TOKEN: "test-token" },
    ["--resume", "abc-123"],
  );
  // The launch itself is unaffected.
  expect(run.args).toEqual(["--auto", "--resume", "abc-123"]);
  const reported = await waitForFile(reportFile);
  expect(reported).toMatch(
    /^agent resume-report --pid \d+ --name claude -- --resume abc-123\n$/u,
  );
});

test("agent-exec does not start the resume reporter outside a Herdr terminal", async () => {
  const harness = await createHarness("claude");
  const reportFile = await installFakeToolkit(harness);
  // Blank the other variable: the test itself may run inside a Herdr terminal.
  harness.run({ HC_TERMINAL_ID: "", OSC7577_TOKEN: "test-token" }, ["hello"]);
  harness.run({ HC_TERMINAL_ID: "t5y", OSC7577_TOKEN: "" }, ["hello"]);
  expect(await waitForFile(reportFile)).toBeNull();
}, 15_000);
