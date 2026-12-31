import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";

// Exercise the actual modify script implementation with representative policy
// data. Windows runs the PowerShell implementation; Unix runs the Python one.
const windows = process.platform === "win32";
if (windows) {
  vi.setConfig({ testTimeout: 30_000 });
}
const dotfiles = path.resolve(import.meta.dirname, "../..");
const windowsSource = path.resolve(dotfiles, "../dotfiles-windows");
const source = windows ? windowsSource : dotfiles;
let directory = "";

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "agent-preferences-test-"));
});

afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

function renderChezmoiTemplate(args: string[], template: string): string {
  const rendered = Bun.spawnSync(["chezmoi", ...args], {
    stdin: new TextEncoder().encode(template),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  expect(rendered.exitCode, new TextDecoder().decode(rendered.stderr)).toBe(0);
  return new TextDecoder().decode(rendered.stdout);
}

async function runModify(
  kind: "json" | "toml",
  values: Record<string, unknown>,
  input: string,
) {
  const extension = windows ? "ps1" : "py";
  const template = await Bun.file(
    path.join(source, `.chezmoitemplates/modify-${kind}.${extension}.tmpl`),
  ).text();
  const script = renderChezmoiTemplate(
    ["execute-template", "--override-data", JSON.stringify(values)],
    template,
  );
  return runScript(kind, script, input);
}

async function runScript(kind: "json" | "toml", script: string, input: string) {
  const extension = windows ? "ps1" : "py";
  // Timed-out runs can still have a PowerShell process reading their script.
  const scriptPath = path.join(
    directory,
    `modify-${kind}-${crypto.randomUUID()}.${extension}`,
  );
  await Bun.write(scriptPath, script);
  const command = windows
    ? ["pwsh", "-NoProfile", "-File", scriptPath]
    : ["python3", scriptPath];
  const result = Bun.spawnSync(command, {
    stdin: new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return {
    status: result.exitCode,
    output: new TextDecoder().decode(result.stdout),
    error: new TextDecoder().decode(result.stderr),
  };
}

describe("agent preference modify scripts", () => {
  const jsonPolicy = {
    set: {
      editorMode: "vim",
      permissions: { defaultMode: "bypassPermissions" },
    },
    remove: ["remoteControlAtStartup"],
  };
  const tomlPolicy = {
    topLevel: { telemetry: "false" },
    sections: { ui: { theme: '"auto"' }, keys: { vim: '"all"' } },
    remove: [{ section: "ui", key: "vim_mode" }],
  };

  test("JSON merges managed settings, removes obsolete keys and preserves runtime state", async () => {
    const input =
      '{"remoteControlAtStartup":true,"model":"keep","permissions":{"extra":"keep","defaultMode":"ask"}}';
    const first = await runModify("json", jsonPolicy, input);
    expect(first.status, first.error).toBe(0);
    expect(JSON.parse(first.output)).toEqual({
      model: "keep",
      editorMode: "vim",
      permissions: { extra: "keep", defaultMode: "bypassPermissions" },
    });
    const second = await runModify("json", jsonPolicy, first.output);
    expect(second.status, second.error).toBe(0);
    expect(second.output).toBe(first.output);
  });

  test("JSON preserves an already satisfied file exactly and rejects invalid input", async () => {
    const satisfied =
      '{ "editorMode": "vim", "permissions": { "defaultMode": "bypassPermissions", "runtime": 1 } }';
    const same = await runModify("json", jsonPolicy, satisfied);
    expect(same.status, same.error).toBe(0);
    expect(same.output).toBe(satisfied);
    const invalid = await runModify("json", jsonPolicy, "{broken");
    const array = await runModify("json", jsonPolicy, "[]");
    expect(invalid.status).not.toBe(0);
    expect(array.status).not.toBe(0);
    const fresh = await runModify("json", jsonPolicy, "");
    expect(fresh.status, fresh.error).toBe(0);
    expect(JSON.parse(fresh.output)).toEqual(jsonPolicy.set);
  });

  test.skipIf(!windows)(
    "Windows JSON adds the managed session hook without removing other hooks",
    async () => {
      const managed = { matcher: "startup", hooks: [{ command: "managed" }] };
      const other = { matcher: "resume", hooks: [{ command: "user" }] };
      const policy = {
        set: { hooks: { SessionStart: [managed] } },
        remove: [],
      };
      const input = JSON.stringify({ hooks: { SessionStart: [other] } });
      const first = await runModify("json", policy, input);
      expect(first.status, first.error).toBe(0);
      expect(JSON.parse(first.output)).toEqual({
        hooks: { SessionStart: [other, managed] },
      });
      const second = await runModify("json", policy, first.output);
      expect(second.status, second.error).toBe(0);
      expect(second.output).toBe(first.output);
      const fresh = await runModify("json", policy, "");
      expect(fresh.status, fresh.error).toBe(0);
      expect(JSON.parse(fresh.output)).toEqual(policy.set);
    },
  );

  test("preserves CRLF input byte-for-byte when settings are already satisfied", async () => {
    const json =
      '{\r\n  "editorMode": "vim",\r\n  "permissions": {"defaultMode": "bypassPermissions"}\r\n}\r\n';
    const toml =
      'telemetry = false\r\n[ui]\r\ntheme = "auto"\r\n[keys]\r\nvim = "all"\r\n';
    const jsonResult = await runModify("json", jsonPolicy, json);
    expect(jsonResult.status, jsonResult.error).toBe(0);
    expect(jsonResult.output).toBe(json);
    const tomlResult = await runModify("toml", tomlPolicy, toml);
    expect(tomlResult.status, tomlResult.error).toBe(0);
    expect(tomlResult.output).toBe(toml);
  });

  test("TOML preserves unrelated state, removes old keys and is idempotent", async () => {
    const input =
      '# keep comment\nmodel = "keep"\n[ui]\nvim_mode = true\ntheme = "dark"\nextra = "keep"\n';
    const first = await runModify("toml", tomlPolicy, input);
    expect(first.status, first.error).toBe(0);
    expect(Bun.TOML.parse(first.output)).toEqual({
      model: "keep",
      telemetry: false,
      ui: { theme: "auto", extra: "keep" },
      keys: { vim: "all" },
    });
    expect(first.output).toContain("# keep comment");
    const second = await runModify("toml", tomlPolicy, first.output);
    expect(second.status, second.error).toBe(0);
    expect(second.output).toBe(first.output);
    const fresh = await runModify("toml", tomlPolicy, "");
    expect(fresh.status, fresh.error).toBe(0);
    expect(Bun.TOML.parse(fresh.output)).toEqual({
      telemetry: false,
      ui: { theme: "auto" },
      keys: { vim: "all" },
    });
  });

  test("TOML updates quoted keys in spaced and quoted headers without losing siblings", async () => {
    const input = `telemetry = false\n[ "ui" ]\n"theme" = "AUTO"\nextra = "keep"\n[ keys ]\n'vim' = "all"\n`;
    const result = await runModify("toml", tomlPolicy, input);
    expect(result.status, result.error).toBe(0);
    expect(Bun.TOML.parse(result.output)).toEqual({
      telemetry: false,
      ui: { theme: "auto", extra: "keep" },
      keys: { vim: "all" },
    });
    const again = await runModify("toml", tomlPolicy, result.output);
    expect(again.status, again.error).toBe(0);
    expect(again.output).toBe(result.output);
  });

  test("TOML replaces a whole managed multiline array and preserves unrelated keys", async () => {
    const policy = {
      topLevel: {},
      sections: { tui: { status_line: '["new", "line"]' } },
      remove: [],
    };
    const input = `[tui]\n"status_line" = [\n  "old", # retained input\n  "line",\n]\nother = "keep"\n`;
    const result = await runModify("toml", policy, input);
    expect(result.status, result.error).toBe(0);
    expect(Bun.TOML.parse(result.output)).toEqual({
      tui: { status_line: ["new", "line"], other: "keep" },
    });
    const again = await runModify("toml", policy, result.output);
    expect(again.output).toBe(result.output);
  });

  test("TOML recognizes a multiline delimiter after an even number of backslashes", async () => {
    const input =
      'prompt = """text\\\\"""\n[ui]\ntheme = "dark"\nextra = "keep"\n';
    const result = await runModify("toml", tomlPolicy, input);
    expect(result.status, result.error).toBe(0);
    expect(Bun.TOML.parse(result.output)).toMatchObject({
      ui: { theme: "auto", extra: "keep" },
    });
  });
  test("TOML updates inline tables without changing nested siblings", async () => {
    const input = `telemetry = false\nui = { theme = "dark", extra = { items = ["a,b", "c"] }, vim_mode = true }\n`;
    const result = await runModify("toml", tomlPolicy, input);
    expect(result.status, result.error).toBe(0);
    expect(Bun.TOML.parse(result.output)).toEqual({
      telemetry: false,
      ui: { theme: "auto", extra: { items: ["a,b", "c"] } },
      keys: { vim: "all" },
    });
    const again = await runModify("toml", tomlPolicy, result.output);
    expect(again.status, again.error).toBe(0);
    expect(again.output).toBe(result.output);
  });
  test("TOML rejects corruption instead of modifying an invalid config", async () => {
    const result = await runModify("toml", tomlPolicy, "not valid toml\n");
    expect(result.status).not.toBe(0);
    expect(result.output).toBe("");
  });

  test("TOML does not treat lines in multiline strings as assignments", async () => {
    const input = 'prompt = """\ntelemetry = true\n"""\n';
    const result = await runModify("toml", tomlPolicy, input);
    expect(result.status, result.error).toBe(0);
    expect(Bun.TOML.parse(result.output)).toEqual({
      prompt: "telemetry = true\n",
      telemetry: false,
      ui: { theme: "auto" },
      keys: { vim: "all" },
    });
  });

  test("replacing a managed multiline TOML value cannot change other values", async () => {
    const input = 'telemetry = """\nmodel = false\n"""\nmodel = "keep"\n';
    const result = await runModify("toml", tomlPolicy, input);
    if (result.status !== 0) {
      expect(result.output).toBe("");
      return;
    }
    expect(Bun.TOML.parse(result.output)).toEqual({
      model: "keep",
      telemetry: false,
      ui: { theme: "auto" },
      keys: { vim: "all" },
    });
  });
});

test("the Claude policy pins Opus 5.6 effort and keeps other models' effort", async () => {
  const policy = z
    .object({
      claude: z.object({
        json: z.object({
          set: z.object({ modelSettings: z.record(z.string(), z.unknown()) }),
        }),
      }),
    })
    .parse(
      await Bun.file(
        path.join(dotfiles, "agent-policy/agent-preferences.json"),
      ).json(),
    );
  const { modelSettings } = policy.claude.json.set;
  const input = JSON.stringify({
    modelSettings: {
      "claude-opus-5-5": { effortLevel: "high" },
      "claude-opus-5-6": { effortLevel: "xhigh" },
    },
  });
  const values = { set: { modelSettings }, remove: [] };
  const first = await runModify("json", values, input);
  expect(first.status, first.error).toBe(0);
  expect(JSON.parse(first.output)).toEqual({
    modelSettings: {
      "claude-opus-5-5": { effortLevel: "high" },
      "claude-opus-5-6": { effortLevel: "medium" },
    },
  });
  const second = await runModify("json", values, first.output);
  expect(second.output).toBe(first.output);
});

test("TOML manages nested sections and preserves their parent and siblings", async () => {
  const policy = {
    topLevel: {},
    sections: { "ui.status_line": { enabled: "true" } },
    remove: [{ section: "ui.status_line", key: "legacy" }],
  };
  const input =
    '[ui]\ntheme = "keep"\n[ "ui" . \'status_line\' ] # keep header\nenabled = false\nlegacy = true\nextra = "keep"\n[ui.prompt]\nstyle = "keep"\n';
  const result = await runModify("toml", policy, input);
  expect(result.status, result.error).toBe(0);
  expect(result.output).toContain("[ \"ui\" . 'status_line' ] # keep header");
  expect(Bun.TOML.parse(result.output)).toEqual({
    ui: {
      theme: "keep",
      status_line: { enabled: true, extra: "keep" },
      prompt: { style: "keep" },
    },
  });
  const again = await runModify("toml", policy, result.output);
  expect(again.status, again.error).toBe(0);
  expect(again.output).toBe(result.output);

  const fresh = await runModify("toml", policy, "");
  expect(fresh.status, fresh.error).toBe(0);
  expect(Bun.TOML.parse(fresh.output)).toEqual({
    ui: { status_line: { enabled: true } },
  });
  const inline = await runModify(
    "toml",
    policy,
    'ui . "status_line" = { enabled = false, extra = "keep" }\n',
  );
  expect(inline.status, inline.error).toBe(0);
  expect(Bun.TOML.parse(inline.output)).toEqual({
    ui: { status_line: { enabled: true, extra: "keep" } },
  });
});

test("Codex merges defaults into new and existing homes without replacing app or hook state", async () => {
  const policy = z
    .object({
      codex: z.object({
        toml: z.object({
          topLevel: z.record(z.string(), z.string()),
          sections: z.record(z.string(), z.record(z.string(), z.string())),
        }),
      }),
    })
    .parse(
      await Bun.file(
        path.join(dotfiles, "agent-policy/agent-preferences.json"),
      ).json(),
    );
  const template = await Bun.file(
    path.join(
      source,
      "private_dot_codex",
      windows
        ? "modify_private_config.toml.ps1.tmpl"
        : "modify_private_config.toml.tmpl",
    ),
  ).text();
  const script = renderChezmoiTemplate(
    ["--source", source, "execute-template"],
    template,
  );
  const fresh = await runScript("toml", script, "");
  expect(fresh.status, fresh.error).toBe(0);
  const config = z
    .record(z.string(), z.unknown())
    .parse(Bun.TOML.parse(fresh.output));
  expect(config).toMatchObject({
    model: "gpt-6.2-sol",
    model_reasoning_effort: "medium",
    plan_mode_reasoning_effort: "xhigh",
  });
  const existing = `model = "previous"
[features]
js_repl = false
[tui]
theme = "catppuccin-latte"
[projects."/work"]
trust_level = "trusted"
[mcp_servers.local]
command = "/local/tool"
[[hooks.SessionStart]]
[[hooks.SessionStart.hooks]]
command = "unrelated"
type = "command"
[hooks.state."local:session_start:0:0"]
trusted_hash = "preserve"
`;
  const first = await runScript("toml", script, existing);
  expect(first.status, first.error).toBe(0);
  const merged = Bun.TOML.parse(first.output);
  expect(merged).toMatchObject({
    model: "gpt-6.2-sol",
    projects: { "/work": { trust_level: "trusted" } },
    mcp_servers: { local: { command: "/local/tool" } },
    hooks: {
      state: { "local:session_start:0:0": { trusted_hash: "preserve" } },
    },
  });
  expect(merged).not.toHaveProperty("tui.theme");
  expect(merged).not.toHaveProperty("features.js_repl");
  expect(merged).toHaveProperty(
    "hooks.SessionStart.0.hooks.0.command",
    "unrelated",
  );
  if (!windows) {
    expect(merged).toHaveProperty(
      "hooks.SessionStart.1.hooks.1.command",
      "toolkit agent identity-hook codex",
    );
    expect(merged).toHaveProperty(
      "hooks.UserPromptSubmit.0.hooks.0.command",
      'bun "$HOME/bin/codex_theme_restart_identity.ts"',
    );
  }
  const again = await runScript("toml", script, first.output);
  expect(again.status, again.error).toBe(0);
  expect(again.output).toBe(first.output);
  for (const [key, literal] of Object.entries(policy.codex.toml.topLevel)) {
    expect(config[key], key).toEqual(
      z
        .object({ value: z.unknown() })
        .parse(Bun.TOML.parse(`value = ${literal}`)).value,
    );
  }
  for (const [section, entries] of Object.entries(policy.codex.toml.sections)) {
    const actual = z.record(z.string(), z.unknown()).parse(config[section]);
    for (const [key, literal] of Object.entries(entries)) {
      expect(actual[key], `${section}.${key}`).toEqual(
        z
          .object({ value: z.unknown() })
          .parse(Bun.TOML.parse(`value = ${literal}`)).value,
      );
    }
  }
}, 30_000);

test.each([
  [
    "claude-code",
    "private_dot_claude/modify_settings.json.ps1.tmpl",
    String.raw`.claude\hooks`,
  ],
  ["codex", "private_dot_codex/modify_hooks.json.ps1.tmpl", ".codex"],
])(
  "Windows %s retires only the legacy Herdr hook",
  async (harness, file, folder) => {
    const template = await Bun.file(path.join(windowsSource, file)).text();
    const modifier = renderChezmoiTemplate(
      ["--source", windowsSource, "execute-template"],
      template,
    );
    const command = `toolkit agent identity-hook ${harness} --local-only`;
    expect(modifier).toContain(command);
    expect(modifier).not.toMatch(/"command":"powershell .*herdr-agent-state/u);
    if (!windows) return;
    const legacyPath = path.join(homedir(), folder, "herdr-agent-state.ps1");
    const legacy = `powershell -NoProfile -ExecutionPolicy Bypass -File "${legacyPath}" session`;
    const managed = { hooks: [{ command, type: "command", timeout: 3 }] };
    const other = { hooks: [{ command: "custom", type: "command" }] };
    const input = JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ command: legacy, type: "command", timeout: 10 }] },
          managed,
          other,
        ],
      },
    });
    const result = await runScript("json", modifier, input);
    expect(result.status, result.error).toBe(0);
    expect(JSON.parse(result.output)).toHaveProperty(
      "hooks.SessionStart",
      harness === "codex" ? [{ hooks: [] }, managed, other] : [managed, other],
    );
    const again = await runScript("json", modifier, result.output);
    expect(again.status, again.error).toBe(0);
    expect(again.output).toBe(result.output);
  },
);

test("Claude settings pin the default model and effort without touching other models", async () => {
  const template = await Bun.file(
    path.join(
      source,
      "private_dot_claude",
      windows
        ? "modify_settings.json.ps1.tmpl"
        : "modify_private_settings.json.tmpl",
    ),
  ).text();
  const script = renderChezmoiTemplate(
    ["--source", source, "execute-template"],
    template,
  );
  const merged = await runScript(
    "json",
    script,
    JSON.stringify({
      model: "sonnet",
      modelSettings: {
        "claude-opus-5-6": { effortLevel: "high", autoCompactWindow: 500_000 },
        "claude-sonnet-5-5": { effortLevel: "high" },
      },
      localOnly: true,
    }),
  );
  expect(merged.status, merged.error).toBe(0);
  expect(JSON.parse(merged.output)).toMatchObject({
    model: "opus",
    modelSettings: {
      "claude-opus-5-6": { effortLevel: "medium", autoCompactWindow: 500_000 },
      "claude-sonnet-5-5": { effortLevel: "high" },
    },
    disableClaudeAiConnectors: true,
    enableArtifact: false,
    localOnly: true,
  });
});

test("Windows installs the shared ci-driver subagent unchanged", async () => {
  const agent = "private_dot_claude/agents/ci-driver.md";
  const [template, shared] = await Promise.all([
    Bun.file(path.join(windowsSource, `${agent}.tmpl`)).text(),
    Bun.file(path.resolve(dotfiles, agent)).text(),
  ]);
  expect(
    renderChezmoiTemplate(
      ["--source", windowsSource, "execute-template"],
      template,
    ),
  ).toBe(shared);
});

test("Windows Antigravity statusLine invokes the AOT binary directly when destDir has no spaces", async () => {
  const template = await Bun.file(
    path.join(
      windowsSource,
      "dot_gemini/antigravity-cli/modify_settings.json.ps1.tmpl",
    ),
  ).text();
  const cleanDest = windows ? String.raw`C:\Users\Jerred` : "/Users/jerred";
  const spacedDest = windows
    ? String.raw`C:\Users\First Last`
    : "/Users/First Last";
  const directModifier = renderChezmoiTemplate(
    ["--source", windowsSource, "--destination", cleanDest, "execute-template"],
    template,
  );
  expect(directModifier).toMatch(
    /[^\s"]+\\\\\.local\\\\bin\\\\agent-statusline\.exe agy/,
  );
  expect(directModifier).not.toContain("agent-statusline.cmd agy");

  const spacedModifier = renderChezmoiTemplate(
    [
      "--source",
      windowsSource,
      "--destination",
      spacedDest,
      "execute-template",
    ],
    template,
  );
  expect(spacedModifier).toContain("agent-statusline.cmd agy");

  const buildTemplate = await Bun.file(
    path.join(
      windowsSource,
      "run_onchange_after_build-agent-statusline.ps1.tmpl",
    ),
  ).text();
  const buildScript = renderChezmoiTemplate(
    ["--source", windowsSource, "--destination", cleanDest, "execute-template"],
    buildTemplate,
  );
  expect(buildScript).toMatch(/# Source hash: [0-9a-f]{64}/);
  expect(buildScript).toMatch(/# Module hash: [0-9a-f]{64}/);
  expect(buildScript).toContain("build -trimpath '-ldflags=-s -w'");
});
