import { afterEach, describe, expect, test } from "vitest";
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
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "AGENT_CLI",
  "AI_AGENT",
  "AGENT_LAUNCH_ID",
  "CLAUDE_CODE_DISABLE_AUTO_MEMORY",
  "DO_NOT_TRACK",
  "DISABLE_TELEMETRY",
  "DISABLE_ERROR_REPORTING",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
  "GROK_MEMORY",
  "GROK_TELEMETRY_ENABLED",
  "GROK_FEEDBACK_ENABLED",
  "GROK_TELEMETRY_MIXPANEL_ENABLED",
  "GROK_TELEMETRY_TRACE_UPLOAD",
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
            MOONSHOT_API_KEY: "retired-fixture",
            KIMI_API_KEY: "retired-fixture",
            CURSOR_API_KEY: "retired-fixture",
            OP_SERVICE_ACCOUNT_TOKEN: "ops-secret",
            ...extraEnv,
          },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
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

describe.skipIf(process.platform === "win32")(
  "agent-exec POSIX wrappers",
  () => {
    test("exports agent identity, fresh lowercase launch UUIDs, and scrubs API keys and stale GH_CONFIG_DIR", async () => {
      const harness = await createHarness("grok");
      const first = harness.run({
        AGENT_LAUNCH_ID: "stale-parent-uuid",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "0",
        DO_NOT_TRACK: "0",
        DISABLE_TELEMETRY: "0",
        DISABLE_ERROR_REPORTING: "0",
        CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "0",
        GROK_MEMORY: "1",
        GROK_TELEMETRY_ENABLED: "1",
        GROK_FEEDBACK_ENABLED: "1",
        GROK_TELEMETRY_MIXPANEL_ENABLED: "1",
        GROK_TELEMETRY_TRACE_UPLOAD: "1",
        GH_CONFIG_DIR: "/stale/gh-agent",
      });
      const second = harness.run();

      expect(first.args).toEqual(["--auto", "hello"]);
      expect(first.env["AGENT_CLI"]).toBe("grok");
      expect(first.env["AI_AGENT"]).toBe("grok");
      expect(first.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBe("1");
      expect(first.env["GROK_MEMORY"]).toBe("0");
      for (const key of [
        "DO_NOT_TRACK",
        "DISABLE_TELEMETRY",
        "DISABLE_ERROR_REPORTING",
        "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
      ]) {
        expect(first.env[key], key).toBe("1");
      }
      for (const key of [
        "GROK_TELEMETRY_ENABLED",
        "GROK_FEEDBACK_ENABLED",
        "GROK_TELEMETRY_MIXPANEL_ENABLED",
        "GROK_TELEMETRY_TRACE_UPLOAD",
      ]) {
        expect(first.env[key], key).toBe("0");
      }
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

    test("Muse applies the system theme and bypass flags to sessions while leaving utility commands alone", async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "muse-wrapper-"));
      temporaryDirectories.push(directory);
      const defaultsPath = path.join(directory, "defaults");
      const wrapperPath = path.join(directory, "muse");
      const execPath = path.join(directory, "agent-exec");
      const wrapper = await Bun.file(
        path.resolve(
          import.meta.dir,
          "../dot_local/share/agent-bin/executable_muse",
        ),
      ).text();
      await Bun.write(
        wrapperPath,
        wrapper.replaceAll("/usr/bin/defaults", defaultsPath),
      );
      await Bun.write(
        defaultsPath,
        '#!/bin/sh\nprintf "%s\\n" "$TEST_APPEARANCE"\n',
      );
      await Bun.write(execPath, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
      await chmod(defaultsPath, 0o755);
      await chmod(execPath, 0o755);

      function launch(appearance: string, args: string[], safe = false) {
        const result = Bun.spawnSync(["/bin/sh", wrapperPath, ...args], {
          env: {
            ...Bun.env,
            TEST_APPEARANCE: appearance,
            AGENT_SAFE: safe ? "1" : "",
          },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(
          0,
        );
        return new TextDecoder().decode(result.stdout).trimEnd().split("\n");
      }
      expect(launch("Dark", ["hello"])).toEqual([
        "muse",
        "--yolo",
        "--disable-sandbox",
        "--",
        "-c",
        'tui.theme="catppuccin-mocha"',
        "hello",
      ]);
      expect(launch("Light", ["hello"])).toEqual([
        "muse",
        "--yolo",
        "--disable-sandbox",
        "--",
        "-c",
        'tui.theme="catppuccin-latte"',
        "hello",
      ]);
      expect(launch("Dark", ["config", "list"])).toEqual([
        "muse",
        "--",
        "config",
        "list",
      ]);
      for (const subcommand of ["resume", "exec"]) {
        expect(launch("Dark", [subcommand, "example"])).toEqual([
          "muse",
          "--",
          subcommand,
          "--yolo",
          "--disable-sandbox",
          "-c",
          'tui.theme="catppuccin-mocha"',
          "example",
        ]);
        expect(launch("Light", [subcommand, "example"], true)).toEqual([
          "muse",
          "--",
          subcommand,
          "-c",
          'tui.theme="catppuccin-latte"',
          "example",
        ]);
      }
    });
  },
);

describe.skipIf(process.platform === "win32")(
  "agent-exec POSIX effort and version caching",
  () => {
    test("AGENT_SAFE overrides persisted bypass defaults and preserves selected safe modes", async () => {
      const agy = await createHarness("agy");
      expect(agy.run({ AGENT_SAFE: "1" }, ["--mode", "plan"]).args).toEqual([
        "--settings",
        '{"toolPermission":"request-review","enableTerminalSandbox":true,"allowNonWorkspaceAccess":false}',
        "--mode",
        "plan",
      ]);
      expect(() => agy.run({ AGENT_SAFE: "1" }, ["--settings", "{}"])).toThrow(
        "conflicts with AGENT_SAFE",
      );
      for (const name of ["claude", "grok"]) {
        const harness = await createHarness(name);
        expect(harness.run({ AGENT_SAFE: "1" }).args).toEqual([
          "--permission-mode",
          "default",
          "hello",
        ]);
        expect(
          harness.run({ AGENT_SAFE: "1" }, ["--permission-mode", "plan"]).args,
        ).toEqual(["--permission-mode", "plan"]);
        expect(() =>
          harness.run({ AGENT_SAFE: "1" }, [
            "--permission-mode",
            "bypassPermissions",
          ]),
        ).toThrow("unsafe permission mode");
      }
      const codex = await createHarness("codex");
      expect(codex.run({ AGENT_SAFE: "1" }).args).toEqual([
        "--ask-for-approval",
        "on-request",
        "--sandbox",
        "read-only",
        "hello",
      ]);
      expect(() =>
        codex.run({ AGENT_SAFE: "1" }, [
          "-c",
          'sandbox_mode="danger-full-access"',
        ]),
      ).toThrow("conflicts with AGENT_SAFE");
      expect(
        codex.run({ AGENT_SAFE: "1" }, ["--", "Explain sandbox_mode"]).args,
      ).toEqual([
        "--ask-for-approval",
        "on-request",
        "--sandbox",
        "read-only",
        "--",
        "Explain sandbox_mode",
      ]);
      expect(
        codex.run({ AGENT_SAFE: "1" }, ["Explain sandbox_mode"]).args.at(-1),
      ).toBe("Explain sandbox_mode");
      const muse = await createHarness("muse");
      for (const flag of ["--yolo", "--disable-sandbox"]) {
        expect(() => muse.run({ AGENT_SAFE: "1" }, [flag])).toThrow(
          "conflicts with AGENT_SAFE",
        );
      }
      // Bun consumes a leading `--` before passing arguments to the test inspector.
      expect(muse.run({ AGENT_SAFE: "1" }, ["--", "--yolo"]).args).toEqual([
        "--yolo",
      ]);
      for (const retired of ["cursor-agent", "kimi"]) {
        const unsupported = await createHarness(retired);
        expect(() => unsupported.run({ AGENT_SAFE: "1" })).toThrow(
          `AGENT_SAFE does not support '${retired}'; refusing launch`,
        );
      }
    });

    test("parses AGENT_EFFORT from CLI args when unset and preserves explicit AGENT_EFFORT", async () => {
      const harness = await createHarness("claude");

      expect(
        harness.run({}, ["--effort", "high", "hello"]).env["AGENT_EFFORT"],
      ).toBe("high");
      expect(
        harness.run({}, ["--effort=max", "hello"]).env["AGENT_EFFORT"],
      ).toBe("max");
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
      expect(
        harness.run({}, ["--", "--effort", "high"]).env["AGENT_EFFORT"],
      ).toBe("");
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
  },
);

const commandHooks = z.array(
  z.object({
    hooks: z.array(z.object({ command: z.string(), timeout: z.number() })),
  }),
);

function dotfilesRoot(): string {
  return path.resolve(import.meta.dir, "..");
}

test("Claude hooks wire the identity command", async () => {
  const claudeSettings = z
    .object({
      hooks: z.object({
        SessionStart: commandHooks,
        SessionEnd: commandHooks,
        SubagentStart: commandHooks,
        SubagentStop: commandHooks,
      }),
    })
    .parse(
      await Bun.file(
        path.join(dotfilesRoot(), "claude-managed/managed-settings.json"),
      ).json(),
    );
  for (const event of ["SessionStart", "SessionEnd", "SubagentStop"] as const) {
    const hook = claudeSettings.hooks[event][0]?.hooks[0];
    expect(hook?.command).toContain("toolkit agent identity-hook claude-code");
    expect(hook?.timeout).toBe(3);
  }
  const subagentStart = claudeSettings.hooks.SubagentStart[0]?.hooks[0];
  expect(subagentStart?.command).toContain(
    "toolkit agent identity-hook claude-code",
  );
  expect(subagentStart?.timeout).toBe(8);
});

test("Codex hooks wire the identity command", async () => {
  const codexConfig = z
    .object({
      hooks: z.object({
        SessionStart: commandHooks,
        UserPromptSubmit: commandHooks,
        SubagentStart: commandHooks,
        SubagentStop: commandHooks,
      }),
    })
    .parse(
      Bun.TOML.parse(
        await Bun.file(
          path.join(dotfilesRoot(), "agent-policy/codex-hooks.toml"),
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
  for (const event of ["SubagentStart", "SubagentStop"] as const) {
    expect(codexConfig.hooks[event][0]?.hooks[0]?.command).toContain(
      "toolkit agent identity-hook codex",
    );
    expect(codexConfig.hooks[event][0]?.hooks[0]?.timeout).toBe(3);
  }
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

test.skipIf(process.platform === "win32")(
  "agent-exec starts the resume reporter for the agent's own pid inside a Herdr terminal",
  async () => {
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
  },
);

test.skipIf(process.platform === "win32")(
  "agent-exec does not start the resume reporter outside a Herdr terminal",
  async () => {
    const harness = await createHarness("claude");
    const reportFile = await installFakeToolkit(harness);
    // Blank the other variable: the test itself may run inside a Herdr terminal.
    harness.run({ HC_TERMINAL_ID: "", OSC7577_TOKEN: "test-token" }, ["hello"]);
    harness.run({ HC_TERMINAL_ID: "t5y", OSC7577_TOKEN: "" }, ["hello"]);
    expect(await waitForFile(reportFile)).toBeNull();
  },
  15_000,
);

test.skipIf(process.platform === "win32")(
  "agent-exec passes --launch-id and optional --terminal-id to toolkit llm proxy env",
  async () => {
    const harness = await createHarness("claude");
    const proxyArgsFile = path.join(
      path.dirname(harness.dummyBinary),
      "proxy-args.txt",
    );
    const fakeToolkit = path.join(path.dirname(harness.dummyBinary), "toolkit");
    await Bun.write(
      fakeToolkit,
      [
        "#!/bin/sh",
        'if [ "$1" = "llm" ] && [ "$2" = "proxy" ] && [ "$3" = "env" ]; then',
        `  printf '%s\\n' "$*" > "${proxyArgsFile}"`,
        String.raw`  printf "export HTTPS_PROXY=%s\n" "http://macbook:v1@proxy:8080"`,
        "fi",
        "",
      ].join("\n"),
    );
    await chmod(fakeToolkit, 0o755);

    const withTerminal = harness.run({
      LLM_GATEWAY_PROXY_URL: "http://proxy:8080",
      HC_TERMINAL_ID: "t16w",
      OSC7577_TOKEN: "",
    });
    const launchWithTerm = LowercaseUuidSchema.parse(
      withTerminal.env["AGENT_LAUNCH_ID"],
    );
    const argsWithTerm = await readFile(proxyArgsFile, "utf8");
    expect(argsWithTerm.trim()).toBe(
      `llm proxy env claude --format sh --launch-id ${launchWithTerm} --terminal-id t16w`,
    );

    const withoutTerminal = harness.run({
      LLM_GATEWAY_PROXY_URL: "http://proxy:8080",
      HC_TERMINAL_ID: "",
      OSC7577_TOKEN: "",
    });
    const launchWithoutTerm = LowercaseUuidSchema.parse(
      withoutTerminal.env["AGENT_LAUNCH_ID"],
    );
    const argsWithoutTerm = await readFile(proxyArgsFile, "utf8");
    expect(argsWithoutTerm.trim()).toBe(
      `llm proxy env claude --format sh --launch-id ${launchWithoutTerm}`,
    );
  },
);

test.skipIf(process.platform === "win32")(
  "NO_GATEWAY=1 launches directly even with an enabled config and proxy override",
  async () => {
    const harness = await createHarness("claude");
    const configDir = path.join(harness.homeDir, ".toolkit", "llm-gateway");
    const configFile = path.join(configDir, "config.json");
    const config = JSON.stringify({
      enabled: true,
      proxyUrl: "http://127.0.0.1:9",
      adminUrl: "https://gateway.example.com",
    });
    await mkdir(configDir, { recursive: true });
    await Bun.write(configFile, config);
    const toolkit = path.join(path.dirname(harness.dummyBinary), "toolkit");
    await Bun.write(toolkit, "#!/bin/sh\nexit 99\n");
    await chmod(toolkit, 0o755);

    const proxyKeys = [
      "HTTP_PROXY",
      "http_proxy",
      "HTTPS_PROXY",
      "https_proxy",
      "ALL_PROXY",
      "all_proxy",
      "NO_PROXY",
      "no_proxy",
    ];
    const inherited = Object.fromEntries(
      proxyKeys.map((key) => [key, "http://127.0.0.1:9"]),
    );
    const result = harness.run(
      {
        ...inherited,
        NO_GATEWAY: "1",
        LLM_GATEWAY_PROXY_URL: "http://127.0.0.1:9",
        HC_TERMINAL_ID: "",
        OSC7577_TOKEN: "",
      },
      ["--resume", "conversation-id"],
    );
    expect(result.args).toEqual(["--auto", "--resume", "conversation-id"]);
    for (const key of proxyKeys) expect(result.env[key]).toBeNull();
    expect(await Bun.file(configFile).text()).toBe(config);

    const grok = await createHarness("grok");
    expect(grok.run({ NO_GATEWAY: "1" }).args).toEqual([
      "--leader-socket",
      path.join(grok.homeDir, ".grok", "leader-no-gateway.sock"),
      "--auto",
      "hello",
    ]);
  },
);

test.skipIf(process.platform === "win32")(
  "agent-exec recycles only stale unproxied grok agent-host daemons when llm-proxy is active",
  async () => {
    const harness = await createHarness("grok");
    const binDir = path.dirname(harness.dummyBinary);
    const procRoot = path.join(path.dirname(binDir), "fake-proc");
    const killLog = path.join(path.dirname(binDir), "kill.log");

    // 41001: stale unproxied agent-host daemon (missing HTTPS_PROXY & GROK_EXTRA_CA_BUNDLE)
    // 41002: healthy proxied agent-host daemon (has both env vars)
    // 41003: unrelated editor mentioning agent-host in args
    // 41004: agent-host daemon with unreadable/empty environment (must NOT be killed)
    // 41006: interactive session whose prompt mentions the daemon commands
    // 41005: stale node daemon inside ~/.grok/runtime/agent-host missing GROK_EXTRA_CA_BUNDLE
    for (const [pid, envPairs] of [
      ["41001", ["HOME=/Users/dev", "PATH=/usr/bin"]],
      [
        "41002",
        [
          "HOME=/Users/dev",
          "HTTPS_PROXY=http://macbook:x@proxy:8080",
          "GROK_EXTRA_CA_BUNDLE=/Users/dev/.toolkit/llm-gateway/ca.pem",
        ],
      ],
      ["41003", ["HOME=/Users/dev", "PATH=/usr/bin"]],
      ["41006", ["HOME=/Users/dev", "PATH=/usr/bin"]],
      ["41004", []],
      ["41005", ["HOME=/Users/dev", "HTTPS_PROXY=http://macbook:x@proxy:8080"]],
      ["41007", ["HOME=/Users/dev", "PATH=/usr/bin"]],
      ["41008", ["HOME=/Users/dev", "NO_GATEWAY=1"]],
    ] as const) {
      const pidDir = path.join(procRoot, pid);
      await mkdir(pidDir, { recursive: true });
      await Bun.write(
        path.join(pidDir, "environ"),
        envPairs.length > 0 ? `${envPairs.join("\0")}\0` : "",
      );
    }

    const fakePs = path.join(binDir, "ps");
    await Bun.write(
      fakePs,
      [
        "#!/bin/sh",
        'if [ "$1" = "-u" ]; then',
        String.raw`  printf "41001 /opt/homebrew/Caskroom/grok-build/2.0.25/agent-host-2.0.25-macos-aarch64 agent-host run --leader-socket /tmp/l.sock\n"`,
        String.raw`  printf "41002 /opt/homebrew/bin/grok agent-host run\n"`,
        String.raw`  printf "41003 /usr/bin/vim /tmp/agent-host-notes.md\n"`,
        String.raw`  printf "41004 /opt/homebrew/bin/agent ah run\n"`,
        String.raw`  printf "41005 /Users/dev/.grok/runtime/node /Users/dev/.grok/runtime/agent-host/index.js\n"`,
        String.raw`  printf "41006 /opt/homebrew/bin/grok --no-memory who is the leader of agent-host run ?\n"`,
        String.raw`  printf "41007 /opt/homebrew/bin/grok leader --leader-socket %s/.grok/leader-no-gateway.sock\n" "$HOME"`,
        String.raw`  printf "41008 /opt/homebrew/bin/grok host-server\n"`,
        "  exit 0",
        "fi",
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(fakePs, 0o755);

    const fakeKill = path.join(binDir, "kill");
    await Bun.write(
      fakeKill,
      [
        "#!/bin/sh",
        'if [ "$1" = "-0" ]; then exit 1; fi',
        `printf '%s\\n' "$*" >> "${killLog}"`,
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(fakeKill, 0o755);

    const fakeToolkit = path.join(binDir, "toolkit");
    await Bun.write(
      fakeToolkit,
      [
        "#!/bin/sh",
        'if [ "$1 $2 $3 $4" = "llm proxy env grok" ]; then',
        String.raw`  printf "export HTTPS_PROXY=%s\n" "http://macbook:v1@proxy:8080"`,
        String.raw`  printf "export GROK_EXTRA_CA_BUNDLE=%s\n" "/Users/dev/.toolkit/llm-gateway/ca.pem"`,
        "fi",
        "",
      ].join("\n"),
    );
    await chmod(fakeToolkit, 0o755);

    harness.run({
      LLM_GATEWAY_PROXY_URL: "http://proxy:8080",
      AGENT_EXEC_PROC_ROOT: procRoot,
      AGENT_EXEC_KILL_BIN: fakeKill,
      OSC7577_TOKEN: "",
    });
    const killLogText = await readFile(killLog, "utf8");
    const killed = killLogText.trim().split("\n");
    expect(killed).toEqual(["-TERM 41001", "-TERM 41005"]);
  },
);
