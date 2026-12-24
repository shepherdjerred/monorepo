import { afterEach, describe, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const dotfiles = path.resolve(import.meta.dirname, "../..");
const agentBin = path.join(dotfiles, "dot_local/share/agent-bin");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function writeExecutable(file: string, contents: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await Bun.write(file, contents);
  await chmod(file, 0o755);
}

/** A home with the wrappers installed the way chezmoi installs them. */
async function createHome() {
  const root = await mkdtemp(path.join(tmpdir(), "llm-proxy-wrappers-"));
  temporaryDirectories.push(root);
  const home = path.join(root, "home");
  const wrappers = path.join(home, ".local/share/agent-bin");
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  for (const name of [
    "agent",
    "agent-exec",
    "ant",
    "browser-use",
    "grok",
    "proxy-exec",
  ]) {
    await writeExecutable(
      path.join(wrappers, name),
      await Bun.file(path.join(agentBin, `executable_${name}`)).text(),
    );
  }
  const env = { HOME: home, PATH: `${wrappers}:${bin}:/usr/bin:/bin` };
  return {
    home,
    wrappers,
    bin,
    log: path.join(root, "toolkit.log"),
    gateway: path.join(home, ".toolkit/llm-gateway"),
    run(
      argv: string[],
      options: { stdin?: string; env?: Record<string, string> } = {},
    ) {
      const result = Bun.spawnSync(argv, {
        env: { ...env, ...options.env },
        stdin: Buffer.from(options.stdin ?? ""),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
      };
    },
  };
}

const reportingCli = [
  "#!/bin/sh",
  String.raw`printf 'proxy=%s key=%s cli=%s\n' "${"$"}{HTTPS_PROXY:-none}" "${"$"}{ANTHROPIC_API_KEY:-none}" "${"$"}{AGENT_CLI:-none}"`,
  String.raw`for arg in "$@"; do printf '<%s>' "$arg"; done`,
  String.raw`printf '\n'`,
  "cat",
  "exit 7",
  "",
].join("\n");

const trickyArguments = ["", "two words", "*", `it's "quoted"`, "$HOME", "--"];
const trickyReport = trickyArguments.map((arg) => `<${arg}>`).join("");

/** Shell body of a chezmoi script template, without its template-only lines. */
async function scriptBody(
  name: string,
  values: Record<string, string> = {},
): Promise<string> {
  let text = await Bun.file(path.join(dotfiles, name)).text();
  for (const [expression, value] of Object.entries(values)) {
    text = text.replaceAll(expression, value);
  }
  return text
    .split("\n")
    .filter((line) => !line.includes("{{"))
    .join("\n");
}

async function bashHome() {
  const home = await createHome();
  const file = path.join(home.home, ".bash_env");
  await Bun.write(file, Bun.file(path.join(dotfiles, "dot_bash_env")));
  return { ...home, file };
}

async function hookHome(toolkitExit: number) {
  const home = await createHome();
  const toolkit = path.join(home.home, ".local/bin/toolkit");
  await writeExecutable(
    toolkit,
    `#!/bin/sh\necho "$*" >> "${home.log}"\nexit ${String(toolkitExit)}\n`,
  );
  const hook = await scriptBody("run_onchange_after_llm-proxy-setup.sh.tmpl");
  return {
    ...home,
    toolkit,
    async runHook() {
      const { exitCode } = home.run(["/bin/sh", "-c", hook]);
      const log = Bun.file(home.log);
      const text = (await log.exists()) ? await log.text() : "";
      const calls = text.split("\n").filter((line) => line !== "");
      return { exitCode, calls };
    },
  };
}

describe.skipIf(process.platform === "win32")("llm-proxy wrappers", () => {
  test.each(["ant", "browser-use"])(
    "%s gains only the proxy and preserves arguments, stdin, and exit code",
    async (cli) => {
      const home = await createHome();
      await writeExecutable(path.join(home.bin, cli), reportingCli);
      const launch = () =>
        home.run([cli, ...trickyArguments], {
          stdin: "from stdin",
          env: {
            ANTHROPIC_API_KEY: "kept",
            LLM_GATEWAY_PROXY_URL: "http://proxy:8080",
          },
        });

      // Without toolkit the CLI still runs, directly.
      expect(launch()).toMatchObject({
        exitCode: 7,
        stdout: `proxy=none key=kept cli=none\n${trickyReport}\nfrom stdin`,
      });

      await writeExecutable(
        path.join(home.bin, "toolkit"),
        `#!/bin/sh\n[ "$1 $2 $3 $4" = "llm proxy env ${cli}" ] || exit 9\necho "export HTTPS_PROXY='http://macbook:x@proxy:8080'"\n`,
      );
      expect(launch()).toMatchObject({
        exitCode: 7,
        stdout: `proxy=http://macbook:x@proxy:8080 key=kept cli=none\n${trickyReport}\nfrom stdin`,
      });

      // A failing toolkit stops the launch instead of bypassing the proxy.
      await writeExecutable(
        path.join(home.bin, "toolkit"),
        "#!/bin/sh\necho 'CA missing' >&2\nexit 3\n",
      );
      expect(launch()).toEqual({
        exitCode: 3,
        stdout: "",
        stderr: "CA missing\n",
      });
    },
  );

  test.each(["ant", "browser-use", "agent"])(
    "%s reports a missing CLI instead of running itself",
    async (cli) => {
      const home = await createHome();
      const result = home.run([cli]);
      expect(result.exitCode).toBe(127);
      expect(result.stderr).toContain(`${cli} is not installed`);
    },
  );

  test("agent runs as Grok", async () => {
    const home = await createHome();
    await writeExecutable(
      path.join(home.bin, "agent"),
      reportingCli.replace("cat\n", ""),
    );
    const result = home.run(["agent", "two words"]);
    expect(result.exitCode).toBe(7);
    expect(result.stdout).toContain("cli=grok");
    expect(result.stdout).toContain(
      "<--permission-mode><auto><--no-memory><two words>",
    );
    expect(
      home.run(["agent", "two words"], { env: { AGENT_SAFE: "1" } }).stdout,
    ).toContain("<--permission-mode><default><two words>");
    expect(
      await Bun.file(path.join(dotfiles, ".chezmoiremove")).text(),
    ).not.toMatch(/^\.local\/share\/agent-bin\/agent$/mu);
  });
});

describe.skipIf(process.platform === "win32")("BASH_ENV", () => {
  test("adds missing wrappers right before the installed CLIs", async () => {
    const home = await bashHome();
    const localBin = path.join(home.home, ".local/bin");
    const printPath = ["bash", "-euo", "pipefail", "-c", 'echo "$PATH"'];
    const pathFor = (value: string) =>
      home.run(printPath, { env: { BASH_ENV: home.file, PATH: value } });

    for (const installed of [
      localBin,
      "/opt/homebrew/bin",
      "/home/linuxbrew/.linuxbrew/bin",
    ]) {
      expect(pathFor(`/venv/bin:/bin:${installed}:/usr/bin`)).toEqual({
        exitCode: 0,
        stdout: `/venv/bin:/bin:${home.wrappers}:${installed}:/usr/bin\n`,
        stderr: "",
      });
    }
    expect(pathFor(`/bin:${localBin}`).stdout).toBe(
      `/bin:${home.wrappers}:${localBin}\n`,
    );
    for (const unchanged of [
      "/stub:/usr/bin:/bin",
      `/venv/bin:${home.wrappers}:${localBin}:/usr/bin:/bin`,
    ]) {
      expect(pathFor(unchanged).stdout).toBe(`${unchanged}\n`);
    }
  });

  test("a stubbed CLI earlier on PATH wins; the real one stays wrapped", async () => {
    const home = await bashHome();
    const localBin = path.join(home.home, ".local/bin");
    const stub = "#!/bin/sh\necho stub\n";
    await writeExecutable(path.join(home.bin, "grok"), stub);
    await writeExecutable(path.join(localBin, "grok"), stub);
    const which = (value: string) =>
      home
        .run(["/bin/bash", "-c", "command -v grok"], {
          env: { BASH_ENV: home.file, PATH: value },
        })
        .stdout.trim();
    expect(which(`${home.bin}:${localBin}:/usr/bin:/bin`)).toBe(
      path.join(home.bin, "grok"),
    );
    expect(which(`/usr/bin:/bin:${localBin}`)).toBe(
      path.join(home.wrappers, "grok"),
    );
  });

  test("never activates mise, prints, or fails a strict script", async () => {
    const home = await bashHome();
    await writeExecutable(
      path.join(home.bin, "mise"),
      "#!/bin/sh\necho 'echo mise-ran'\necho mise-ran >&2\nexit 1\n",
    );
    const strict = home.run(["bash", "-euo", "pipefail", "-s"], {
      env: { BASH_ENV: home.file },
      stdin: "echo from-stdin",
    });
    expect(strict).toEqual({ exitCode: 0, stdout: "from-stdin\n", stderr: "" });

    const bare = Bun.spawnSync(["/bin/bash", "-euc", "echo ok"], {
      env: { BASH_ENV: home.file },
      stdin: Buffer.from(""),
      windowsHide: true,
    });
    expect(bare.stdout.toString()).toBe("ok\n");
    expect(bare.exitCode).toBe(0);
  });

  test("login shells still get the full setup", async () => {
    const home = await bashHome();
    await Bun.write(
      path.join(home.home, ".bash_profile"),
      Bun.file(path.join(dotfiles, "dot_bash_profile")),
    );
    const result = home.run([
      "bash",
      "-lc",
      'type -t turbo_cache_local; echo "$BASH_ENV"',
    ]);
    expect(result.stdout).toBe(`function\n${home.file}\n`);
  });
});

describe.skipIf(process.platform === "win32")("llm-proxy setup hook", () => {
  test("syncs and enables a new workstation", async () => {
    const home = await hookHome(0);
    expect(await home.runHook()).toEqual({
      exitCode: 0,
      calls: ["llm proxy sync-ca", "llm proxy enable"],
    });
  });

  test("leaves an existing choice alone, including disabled", async () => {
    const home = await hookHome(0);
    await mkdir(home.gateway, { recursive: true });
    await Bun.write(path.join(home.gateway, "config.json"), "{}");
    expect(await home.runHook()).toEqual({
      exitCode: 0,
      calls: ["llm proxy sync-ca"],
    });
  });

  test("never fails chezmoi apply when offline or without toolkit", async () => {
    const home = await hookHome(1);
    expect(await home.runHook()).toEqual({
      exitCode: 0,
      calls: ["llm proxy sync-ca"],
    });
    await rm(home.toolkit);
    await rm(home.log);
    expect(await home.runHook()).toEqual({ exitCode: 0, calls: [] });
  });
});

describe.skipIf(process.platform === "win32")("Hermes gateway routing", () => {
  test("manages only the routing lines and is idempotent", async () => {
    const home = await createHome();
    const script = await scriptBody(
      "run_after_hermes-gateway-routing.sh.tmpl",
      {
        "{{ .chezmoi.hostname }}": "jobs",
      },
    );
    const run = () => home.run(["/bin/sh", "-c", script]);
    const envFile = path.join(home.home, ".hermes/.env");

    expect(run()).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(await Bun.file(envFile).exists()).toBe(false);

    await mkdir(path.dirname(envFile), { recursive: true });
    await Bun.write(
      envFile,
      "# keep\nOPENAI_KEY_PLACEHOLDER=a=b\nexport OPENAI_BASE_URL=https://old.invalid\nOPENAI_BASE_URL=https://duplicate.invalid\n",
    );
    const first = run();
    expect(first.exitCode).toBe(0);
    expect(first.stderr).not.toContain("a=b");
    const expected = [
      "# keep",
      "OPENAI_KEY_PLACEHOLDER=a=b",
      "OPENAI_BASE_URL=https://llm-gateway.tailnet-1a49.ts.net/openai/v1",
      "ANTHROPIC_BASE_URL=https://llm-gateway.tailnet-1a49.ts.net/anthropic",
      'ANTHROPIC_CUSTOM_HEADERS="X-LLM-Host: jobs"',
      "",
    ].join("\n");
    expect(await Bun.file(envFile).text()).toBe(expected);
    expect(run()).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(await Bun.file(envFile).text()).toBe(expected);
  });
});
