import { afterEach, describe, expect, test } from "vitest";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  buildPassthroughInvocation,
  lookupExecutable,
  shimDirectory,
  spawnPassthroughInvocation,
} from "#lib/passthrough.ts";
import {
  hasTemporalHomelabProfile,
  TEMPORAL_HOMELAB_ADDRESS,
  TEMPORAL_HOMELAB_NAMESPACE,
  TEMPORAL_HOMELAB_TLS,
  temporalConfigPath,
} from "#lib/passthrough/temporal.ts";
import { isAgentEnvironment } from "#lib/tracker/actor.ts";

const HelpReport = z.object({
  args: z.array(z.string()),
  homes: z.array(z.string()),
  token: z.string(),
  opts: z.string(),
  found: z.array(z.string()),
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true });
  }
});

function invocation(command: string, args: readonly string[] = []) {
  const result = buildPassthroughInvocation(command, args, {});
  if (result === null) {
    throw new Error(`No passthrough registered for ${command}`);
  }
  return result;
}

describe("passthrough registry", () => {
  test.each([
    ["gh", "gh", []],
    ["woodpecker", "woodpecker-cli", []],
    ["git-spice", "git-spice", []],
    ["spice", "git-spice", []],
    ["grafana", "gcx", []],
    ["prom", "gcx", ["metrics"]],
    ["loki", "gcx", ["logs"]],
    ["tempo", "gcx", ["traces"]],
    ["argocd", "argocd", ["--grpc-web"]],
    ["cf", "cf", []],
    ["tailscale", "tailscale", []],
  ])("maps %s to %s", (command, executable, expectedArgs) => {
    const result = invocation(command);
    expect(result.executable).toBe(executable);
    expect(result.args).toEqual(expectedArgs);
  });

  test("injects environment defaults", () => {
    expect(invocation("gh").env["GH_REPO"]).toBe("shepherdjerred/monorepo");
    expect(invocation("argocd").env["ARGOCD_SERVER"]).toBe(
      "argocd.tailnet-1a49.ts.net",
    );
  });

  test("explicit flags override argument defaults", () => {
    expect(invocation("prom", ["--context=other", "query", "up"]).args).toEqual(
      ["metrics", "--context=other", "query", "up"],
    );
    expect(
      invocation("temporal", ["--profile", "other", "workflow"]).args,
    ).toEqual(["--profile", "other", "workflow"]);
    expect(
      invocation("argocd", ["--grpc-web=false", "app", "list"]).args,
    ).toEqual(["--grpc-web=false", "app", "list"]);
  });

  test.each([
    ["grafana", ["--context=other", "dashboards", "list"]],
    ["prom", ["metrics", "--context=other", "query", "up"]],
    ["loki", ["logs", "--context=other", "query", "{}"]],
    ["tempo", ["traces", "--context=other", "query", "trace-id"]],
  ])("an explicit context overrides the %s default", (command, expected) => {
    const userArgs = expected.slice(command === "grafana" ? 0 : 1);
    expect(invocation(command, userArgs).args).toEqual(expected);
  });

  test("explicit environment values and flags override environment defaults", () => {
    const ghEnv = buildPassthroughInvocation("gh", [], {
      GH_REPO: "owner/repo",
    });
    const ghFlag = buildPassthroughInvocation(
      "gh",
      ["--repo", "owner/repo"],
      {},
    );
    const argocdFlag = buildPassthroughInvocation(
      "argocd",
      ["--server=other.example", "app", "list"],
      {},
    );
    const temporalEnv = buildPassthroughInvocation("temporal", ["workflow"], {
      TEMPORAL_ADDRESS: "temporal.example:7233",
    });
    const argocdEnv = buildPassthroughInvocation("argocd", [], {
      ARGOCD_SERVER: "other.example",
    });
    expect(ghEnv?.env["GH_REPO"]).toBe("owner/repo");
    expect(ghFlag?.env["GH_REPO"]).toBeUndefined();
    expect(
      buildPassthroughInvocation("gh", ["-Rowner/repo", "pr", "view"], {})?.env[
        "GH_REPO"
      ],
    ).toBeUndefined();
    expect(argocdFlag?.env["ARGOCD_SERVER"]).toBeUndefined();
    expect(temporalEnv?.executable).toBe("temporal");
    expect(temporalEnv?.args).toEqual(["workflow"]);
    expect(argocdEnv?.env["ARGOCD_SERVER"]).toBe("other.example");
  });

  test("uses the direct Temporal CLI without a profile for the in-cluster frontend", () => {
    const result = buildPassthroughInvocation(
      "temporal",
      ["operator", "cluster", "health"],
      { TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233" },
    );
    expect(result?.executable).toBe("temporal");
    expect(result?.args).toEqual(["operator", "cluster", "health"]);
  });

  test("Linear writes are no longer registered", () => {
    expect(
      buildPassthroughInvocation("linear", ["issue", "create"], {}),
    ).toBeNull();
  });

  test("preserves every user argument after the fixed prefix", () => {
    const args = ["query", "a b", "", "--", "--literal"];
    expect(invocation("loki", args).args).toEqual(["logs", ...args]);
  });

  test("returns null for non-platform commands", () => {
    expect(buildPassthroughInvocation("history", [], {})).toBeNull();
    expect(buildPassthroughInvocation("gf", [], {})).toBeNull();
  });

  test("injects --no-prompt for git-spice and spice only in agent/CI environments", () => {
    expect(isAgentEnvironment({})).toBe(false);
    expect(isAgentEnvironment({ CLAUDECODE: "1" })).toBe(true);
    expect(isAgentEnvironment({ CI: "true" })).toBe(true);
    expect(isAgentEnvironment({ TRACKER_ACTOR_KIND: "agent" })).toBe(true);
    expect(isAgentEnvironment({ TRACKER_ACTOR_KIND: "runner" })).toBe(true);
    expect(isAgentEnvironment({ TRACKER_ACTOR_HARNESS: "codex" })).toBe(true);

    for (const command of ["git-spice", "spice"] as const) {
      expect(
        buildPassthroughInvocation(command, ["branch", "submit"], {})?.args,
      ).toEqual(["branch", "submit"]);

      expect(
        buildPassthroughInvocation(command, ["branch", "submit"], {
          CLAUDECODE: "1",
        })?.args,
      ).toEqual(["branch", "submit", "--no-prompt"]);

      expect(
        buildPassthroughInvocation(command, ["repo", "sync"], {
          CI: "1",
        })?.args,
      ).toEqual(["repo", "sync", "--no-prompt"]);

      expect(
        buildPassthroughInvocation(command, ["bs", "--", "--literal"], {
          CLAUDECODE: "1",
        })?.args,
      ).toEqual(["bs", "--no-prompt", "--", "--literal"]);

      expect(
        buildPassthroughInvocation(command, ["--prompt", "branch", "submit"], {
          ANTIGRAVITY_AGENT: "1",
        })?.args,
      ).toEqual(["--prompt", "branch", "submit"]);

      expect(
        buildPassthroughInvocation(
          command,
          ["branch", "submit", "--no-prompt"],
          { ANTIGRAVITY_AGENT: "1" },
        )?.args,
      ).toEqual(["branch", "submit", "--no-prompt"]);

      for (const skipped of [
        ["--help"],
        ["-h"],
        ["--version"],
        ["version"],
        ["auth", "login"],
        ["shell", "completion"],
      ]) {
        expect(
          buildPassthroughInvocation(command, skipped, { CLAUDECODE: "1" })
            ?.args,
        ).toEqual(skipped);
      }
    }
  });
});

describe("Temporal passthrough homelab defaults (AI-1393)", () => {
  test("forwards Temporal root help and version flags without a profile or homelab env defaults", async () => {
    const dir = await fakePath();
    const withProfileFile = path.join(dir, "with-profile.toml");
    await Bun.write(
      withProfileFile,
      '[profile.homelab]\naddress = "temporal.tailnet-1a49.ts.net:443"\n',
    );
    const missingFile = path.join(dir, "missing.toml");

    expect(
      buildPassthroughInvocation("temporal", ["--help"], {
        TEMPORAL_CONFIG_FILE: withProfileFile,
      })?.args,
    ).toEqual(["--help"]);
    expect(
      buildPassthroughInvocation("temporal", ["--version"], {
        TEMPORAL_CONFIG_FILE: withProfileFile,
      })?.args,
    ).toEqual(["--version"]);
    expect(
      buildPassthroughInvocation("temporal", ["workflow", "--help"], {
        TEMPORAL_CONFIG_FILE: withProfileFile,
      })?.args,
    ).toEqual(["--profile", "homelab", "workflow", "--help"]);

    const helpWithoutProfile = buildPassthroughInvocation(
      "temporal",
      ["--help"],
      { TEMPORAL_CONFIG_FILE: missingFile },
    );
    expect(helpWithoutProfile?.args).toEqual(["--help"]);
    expect(helpWithoutProfile?.env["TEMPORAL_ADDRESS"]).toBeUndefined();
    expect(helpWithoutProfile?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
    expect(helpWithoutProfile?.env["TEMPORAL_TLS"]).toBeUndefined();
  });

  test("uses --profile homelab when present and falls back to homelab env defaults when absent", async () => {
    expect(
      temporalConfigPath(
        { APPDATA: String.raw`C:\Users\alice\AppData\Roaming` },
        "win32",
      ),
    ).toBe(String.raw`C:\Users\alice\AppData\Roaming\temporalio\temporal.toml`);
    expect(temporalConfigPath({ HOME: "/Users/alice" }, "darwin")).toBe(
      "/Users/alice/Library/Application Support/temporalio/temporal.toml",
    );
    expect(temporalConfigPath({ HOME: "/home/alice" }, "linux")).toBe(
      "/home/alice/.config/temporalio/temporal.toml",
    );

    const dir = await fakePath();
    const profileFile = path.join(dir, "temporal.toml");
    await Bun.write(
      profileFile,
      '[profile]\n[profile.homelab]\naddress = "temporal.tailnet-1a49.ts.net:443"\nnamespace = "prod"\n',
    );
    expect(
      hasTemporalHomelabProfile({ TEMPORAL_CONFIG_FILE: profileFile }),
    ).toBe(true);

    const withProfile = buildPassthroughInvocation(
      "temporal",
      ["workflow", "list"],
      { TEMPORAL_CONFIG_FILE: profileFile },
    );
    expect(withProfile?.args).toEqual([
      "--profile",
      "homelab",
      "workflow",
      "list",
    ]);
    expect(withProfile?.env["TEMPORAL_ADDRESS"]).toBeUndefined();
    expect(withProfile?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
    expect(withProfile?.env["TEMPORAL_TLS"]).toBeUndefined();

    const explicitAddress = buildPassthroughInvocation(
      "temporal",
      ["workflow", "list", "--address", "localhost:7233"],
      { TEMPORAL_CONFIG_FILE: profileFile },
    );
    expect(explicitAddress?.args).toEqual([
      "workflow",
      "list",
      "--address",
      "localhost:7233",
    ]);

    const missingFile = path.join(dir, "absent.toml");
    expect(
      hasTemporalHomelabProfile({ TEMPORAL_CONFIG_FILE: missingFile }),
    ).toBe(false);
    const fallback = buildPassthroughInvocation(
      "temporal",
      ["workflow", "list"],
      { TEMPORAL_CONFIG_FILE: missingFile },
    );
    expect(fallback?.args).toEqual(["workflow", "list"]);
    expect(fallback?.env["TEMPORAL_ADDRESS"]).toBe(TEMPORAL_HOMELAB_ADDRESS);
    expect(fallback?.env["TEMPORAL_NAMESPACE"]).toBe(
      TEMPORAL_HOMELAB_NAMESPACE,
    );
    expect(fallback?.env["TEMPORAL_TLS"]).toBe(TEMPORAL_HOMELAB_TLS);

    const fallbackWithAddressFlag = buildPassthroughInvocation(
      "temporal",
      ["workflow", "list", "--address=localhost:7233"],
      { TEMPORAL_CONFIG_FILE: missingFile },
    );
    expect(fallbackWithAddressFlag?.env["TEMPORAL_ADDRESS"]).toBeUndefined();
    expect(fallbackWithAddressFlag?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
    expect(fallbackWithAddressFlag?.env["TEMPORAL_TLS"]).toBeUndefined();

    const fallbackWithEnvAddress = buildPassthroughInvocation(
      "temporal",
      ["workflow", "list"],
      {
        TEMPORAL_CONFIG_FILE: missingFile,
        TEMPORAL_ADDRESS: "temporal-temporal-server-service:7233",
      },
    );
    expect(fallbackWithEnvAddress?.env["TEMPORAL_ADDRESS"]).toBe(
      "temporal-temporal-server-service:7233",
    );
    expect(fallbackWithEnvAddress?.env["TEMPORAL_NAMESPACE"]).toBeUndefined();
    expect(fallbackWithEnvAddress?.env["TEMPORAL_TLS"]).toBeUndefined();
  });
});

describe("gcx passthrough agent mode", () => {
  test("suppresses gcx agent-mode stdout hints for explicit machine-readable output (AI-527)", () => {
    for (const command of ["grafana", "prom", "loki", "tempo"] as const) {
      for (const outputArgs of [
        ["query", "up", "-o", "json"],
        ["query", "up", "--output", "json"],
        ["query", "up", "--output=json"],
        ["query", "up", "-ojson"],
        ["query", "up", "-o=json"],
        ["query", "up", "-o", "yaml"],
      ]) {
        expect(
          buildPassthroughInvocation(command, outputArgs, { CLAUDECODE: "1" })
            ?.env["GCX_AGENT_MODE"],
        ).toBe("false");
      }

      expect(
        buildPassthroughInvocation(command, ["query", "up"], {
          CLAUDECODE: "1",
        })?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
      expect(
        buildPassthroughInvocation(command, ["query", "up", "-o", "agents"], {
          CLAUDECODE: "1",
        })?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
      expect(
        buildPassthroughInvocation(
          command,
          ["query", "up", "--output=agents"],
          { CLAUDECODE: "1" },
        )?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
      expect(
        buildPassthroughInvocation(
          command,
          ["query", "up", "-o", "json", "--agent"],
          { CLAUDECODE: "1" },
        )?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
      expect(
        buildPassthroughInvocation(command, ["query", "up", "-o", "json"], {
          CLAUDECODE: "1",
          GCX_AGENT_MODE: "true",
        })?.env["GCX_AGENT_MODE"],
      ).toBe("true");
      expect(
        buildPassthroughInvocation(
          command,
          ["query", "up", "--", "-o", "json"],
          { CLAUDECODE: "1" },
        )?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
      expect(
        buildPassthroughInvocation(command, ["query", "up", "-o"], {
          CLAUDECODE: "1",
        })?.env["GCX_AGENT_MODE"],
      ).toBeUndefined();
    }
  });
});

type ToolkitResult = {
  readonly code: number;
  readonly signalCode: NodeJS.Signals | number | null;
  readonly stdout: string;
  readonly stderr: string;
};

async function fakePath(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "toolkit-passthrough-"));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeExecutable(
  directory: string,
  name: string,
  source: string,
): Promise<void> {
  const executablePath = path.join(directory, name);
  await Bun.write(executablePath, source);
  await chmod(executablePath, 0o755);
}

async function runToolkit(
  directory: string,
  args: readonly string[],
  stdin: string,
  options: {
    readonly includeSystemPath?: boolean;
    readonly extraEnv?: Record<string, string>;
  } = {},
): Promise<ToolkitResult> {
  const includeSystemPath = options.includeSystemPath ?? true;
  const extraEnv = options.extraEnv ?? {};
  const entrypoint = path.resolve(import.meta.dir, "../../src/index.ts");
  const child = Bun.spawn([process.execPath, entrypoint, ...args], {
    env: {
      ...Bun.env,
      ...extraEnv,
      PATH: includeSystemPath ? `${directory}:/usr/bin:/bin` : directory,
      FAKE_MARKER: "from-environment",
      FAKE_EXIT_CODE: "23",
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  await child.stdin.write(stdin);
  await child.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, signalCode: child.signalCode, stdout, stderr };
}

describe.skipIf(process.platform === "win32")("passthrough subprocess", () => {
  test.each([
    ["--help"],
    ["-h"],
    ["--version"],
    ["version", "--client"],
    ["app", "--help"],
    ["app", "rollback", "--help"],
    ["account", "generate-token", "-h"],
    ["help"],
    ["help", "app", "rollback"],
    ["help", "app", "--loglevel", "debug"],
    ["help", "--", "app"],
    ["--grpc-web", "--loglevel", "debug", "help", "app"],
    ["--grpc-web=false", "-H", "example: value", "help", "app"],
    ["-Hexample:value", "help", "app"],
    ["--help=true"],
    ["app", "rollback", "--help=true"],
    ["app", "rollback", "-h=1"],
    ["--loglevel", "debug", "app", "rollback", "--help"],
  ])(
    "does not forward an ArgoCD token to metadata command %s",
    async (...args) => {
      const directory = await fakePath();
      await writeExecutable(
        directory,
        "argocd",
        `#!/bin/sh
if [ -n "\${ARGOCD_AUTH_TOKEN:-}" ]; then
  printf 'credential:present\\n'
else
  printf 'credential:absent\\n'
fi
`,
      );

      const result = await runToolkit(directory, ["argocd", ...args], "", {
        extraEnv: { ARGOCD_AUTH_TOKEN: "metadata-test-token" },
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe("credential:absent\n");
    },
  );

  test("preserves the ArgoCD token for server commands", async () => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      `#!/bin/sh
if [ -n "\${ARGOCD_AUTH_TOKEN:-}" ]; then
  printf 'credential:present\\n'
fi
`,
    );

    const result = await runToolkit(directory, ["argocd", "app", "list"], "", {
      extraEnv: { ARGOCD_AUTH_TOKEN: "metadata-test-token" },
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("credential:present\n");
  });

  test("inherits streams and environment, preserves args, and mirrors exit code", async () => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "gh",
      `#!/bin/sh
printf 'args:'
for arg in "$@"; do printf '<%s>' "$arg"; done
printf '\nrepo:%s\nmarker:%s\n' "$GH_REPO" "$FAKE_MARKER"
cat
printf 'fake stderr\n' >&2
exit "$FAKE_EXIT_CODE"
`,
    );

    const result = await runToolkit(
      directory,
      ["gh", "pr", "view", "a b", "--", "--literal"],
      "from stdin\n",
    );
    expect(result.code).toBe(23);
    expect(result.signalCode).toBeNull();
    expect(result.stdout).toBe(
      "args:<pr><view><a b><--><--literal>\nrepo:shepherdjerred/monorepo\nmarker:from-environment\nfrom stdin\n",
    );
    expect(result.stderr).toBe("fake stderr\n");
  });

  test("reports a missing executable with exit 127", async () => {
    const directory = await fakePath();
    // `cf` resolves CF_API_TOKEN before dispatch; stub it ambient so the
    // broker never shells out (turbo strips ambient secrets from test env).
    const result = await runToolkit(directory, ["cf"], "", {
      includeSystemPath: false,
      extraEnv: { CF_API_TOKEN: "test-token" },
    });
    expect(result.code).toBe(127);
    expect(result.stderr).toBe("toolkit: required executable not found: cf\n");
  });

  test.each(["tailscale", "argocd"])(
    "%s mirrors child signal termination",
    async (command) => {
      const directory = await fakePath();
      await writeExecutable(directory, command, "#!/bin/sh\nkill -TERM $$\n");
      const result = await runToolkit(directory, [command], "", {
        extraEnv: { ARGOCD_AUTH_TOKEN: "synthetic-operator-token" },
      });
      expect(result.code).toBe(143);
      expect(result.signalCode).toBe("SIGTERM");
    },
  );

  test.each(["tailscale", "argocd"])(
    "%s preserves application-specific signal handling",
    async (command) => {
      const directory = await fakePath();
      await writeExecutable(
        directory,
        command,
        `#!${process.execPath}
process.on("SIGQUIT", () => {
  console.log("received");
  process.exit(0);
});
console.log("ready");
setInterval(() => {}, 1000);
`,
      );
      const entrypoint = path.resolve(import.meta.dir, "../../src/index.ts");
      const child = Bun.spawn([process.execPath, entrypoint, command], {
        env: {
          ...Bun.env,
          PATH: `${directory}:/usr/bin:/bin`,
          ARGOCD_AUTH_TOKEN: "synthetic-operator-token",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let stdout = "";
      while (!stdout.includes("ready\n")) {
        const read = await Promise.race([
          reader.read(),
          Bun.sleep(5000).then(() => {
            throw new Error("Timed out waiting for the passthrough child");
          }),
        ]);
        if (read.done) {
          throw new Error(
            "Passthrough child exited before announcing readiness",
          );
        }
        stdout += decoder.decode(read.value, { stream: true });
      }
      child.kill("SIGQUIT");
      while (true) {
        const read = await reader.read();
        if (read.done) {
          break;
        }
        stdout += decoder.decode(read.value, { stream: true });
      }
      stdout += decoder.decode();
      const exitCode = await child.exited;
      expect(stdout).toContain("ready");
      expect(stdout).toContain("received");
      expect(exitCode).toBe(0);
      expect(child.signalCode).toBeNull();
    },
  );
});

test.skipIf(process.platform === "win32")(
  "hides the native token default while preserving authentication, options, streams and exit",
  async () => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      `#!${process.execPath}
const token = process.env.ARGOCD_AUTH_TOKEN;
if (!token) throw new Error("Authentication was lost");
const input = await Bun.stdin.text();
await Bun.stdout.write("stdout:" + process.env.ARGOCD_OPTS + ":" + input);
console.error("stderr:preserved");
process.exit(23);
`,
    );
    const result = await runToolkit(
      directory,
      ["argocd", "app", "get", "--invalid"],
      "input\n",
      {
        extraEnv: {
          ARGOCD_AUTH_TOKEN: "synthetic-operator-token",
          ARGOCD_OPTS: "--loglevel debug",
        },
      },
    );
    expect(result.code).toBe(23);
    expect(result.stdout).toBe(
      'stdout:--auth-token "" --loglevel debug:input\n',
    );
    expect(result.stderr).toBe("stderr:preserved\n");
  },
);
test.skipIf(process.platform === "win32")(
  "library Argo passthrough protects help defaults and returns a signal exit without terminating its caller",
  async () => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      '#!/bin/sh\nprintf "%s" "$ARGOCD_OPTS"\nkill -TERM $$\n',
    );
    const runner = path.join(directory, "library.ts");
    const module = path.resolve(
      import.meta.dir,
      "../../src/lib/passthrough.ts",
    );
    await Bun.write(
      runner,
      `import { spawnPassthroughInvocation } from ${JSON.stringify(module)};
const code = await spawnPassthroughInvocation({executable:"argocd",args:["app","list"],env:Bun.env});
console.log("library returned:" + code);
`,
    );
    const child = Bun.spawn([process.execPath, runner], {
      env: {
        ...Bun.env,
        PATH: `${directory}:/usr/bin:/bin`,
        ARGOCD_AUTH_TOKEN: "synthetic-operator-token",
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(code).toBe(0);
    expect(stdout).toBe('--auth-token ""library returned:143\n');
    expect(stderr).toBe("");
  },
);

test.skipIf(process.platform === "win32")(
  "library passthrough terminates its child when the caller cancels",
  async () => {
    const directory = await fakePath();
    await writeExecutable(directory, "git-spice", "#!/bin/sh\nexec sleep 30\n");
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => {
      controller.abort();
    }, 200);
    const code = await spawnPassthroughInvocation(
      {
        executable: "git-spice",
        args: ["branch", "merge"],
        env: { ...Bun.env, PATH: `${directory}:/usr/bin:/bin` },
      },
      { stdoutToStderr: true, signal: controller.signal },
    );
    expect(code).toBe(143);
    expect(Date.now() - started).toBeLessThan(10_000);
  },
);

test
  .skipIf(process.platform === "win32")
  .each(["--auth-token synthetic-secret", "--auth-token=synthetic-secret"])(
  "rejects token defaults in ARGOCD_OPTS without echoing credentials: %s",
  async (options) => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      "#!/bin/sh\nprintf 'must not run'\n",
    );
    const result = await runToolkit(
      directory,
      ["argocd", "app", "get", "--help"],
      "",
      {
        extraEnv: {
          ARGOCD_AUTH_TOKEN: "synthetic-operator-token",
          ARGOCD_OPTS: options,
        },
      },
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("use ARGOCD_AUTH_TOKEN instead");
    expect(result.stderr).not.toContain("synthetic-secret");
  },
);

test.skipIf(process.platform === "win32")(
  "help cannot read a config-file token or a token passed on the command line",
  async () => {
    const sentinel = "sentinel-argocd-help-token";
    const home = await mkdtemp(path.join(tmpdir(), "toolkit-argocd-home-"));
    temporaryDirectories.push(home);
    const configDirectory = path.join(
      home,
      "Library",
      "Application Support",
      "argocd",
    );
    await mkdir(configDirectory, { recursive: true });
    await Bun.write(
      path.join(configDirectory, "config"),
      `contexts:\n  current: {token: ${sentinel}}\n`,
    );
    await Bun.write(path.join(home, ".argocd"), `token: ${sentinel}\n`);
    const xdg = path.join(home, ".config");
    await mkdir(path.join(xdg, "argocd"), { recursive: true });
    await Bun.write(path.join(xdg, "argocd", "config"), `token: ${sentinel}\n`);
    const selected = path.join(home, "selected-config");
    await Bun.write(selected, `token: ${sentinel}\n`);

    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      `#!${process.execPath}
import { readFileSync } from "node:fs";
const homes = [process.env.HOME, process.env.XDG_CONFIG_HOME];
const candidates = [
  process.env.HOME + "/Library/Application Support/argocd/config",
  process.env.HOME + "/.argocd",
  process.env.XDG_CONFIG_HOME + "/argocd/config",
];
const found = [];
for (const candidate of candidates) {
  try {
    found.push(readFileSync(candidate, "utf8"));
  } catch {
    found.push("missing");
  }
}
console.log(JSON.stringify({
  args: process.argv.slice(2),
  homes,
  token: process.env.ARGOCD_AUTH_TOKEN ?? "",
  opts: process.env.ARGOCD_OPTS ?? "",
  found,
}));
`,
    );

    const help = await runToolkit(
      directory,
      [
        "argocd",
        "--auth-token",
        sentinel,
        "--config",
        selected,
        "app",
        "get",
        "--help",
      ],
      "",
      {
        extraEnv: {
          ARGOCD_AUTH_TOKEN: sentinel,
          HOME: home,
          XDG_CONFIG_HOME: xdg,
        },
      },
    );
    expect(help.code).toBe(0);
    expect(help.stdout).not.toContain(sentinel);
    expect(help.stderr).not.toContain(sentinel);
    const reported = HelpReport.parse(JSON.parse(help.stdout));
    expect(reported.token).toBe("");
    expect(reported.args).not.toContain("--auth-token");
    expect(reported.args).not.toContain("--config");
    expect(reported.args).not.toContain(selected);
    expect(reported.args).toContain("--help");
    expect(reported.opts).toContain('--auth-token ""');
    expect(reported.homes[0]).not.toBe(home);
    expect(reported.homes[1]).toBe(reported.homes[0]);
    expect(reported.found).toEqual(["missing", "missing", "missing"]);
    if (reported.homes[0] !== undefined)
      temporaryDirectories.push(reported.homes[0]);

    const operational = await runToolkit(
      directory,
      ["argocd", "--auth-token", sentinel, "app", "list"],
      "",
      {
        extraEnv: {
          ARGOCD_AUTH_TOKEN: sentinel,
          HOME: home,
          XDG_CONFIG_HOME: xdg,
        },
      },
    );
    expect(operational.code).toBe(0);
    const kept = HelpReport.pick({
      args: true,
      homes: true,
      token: true,
    }).parse(JSON.parse(operational.stdout));
    expect(kept.token).toBe(sentinel);
    expect(kept.args).toContain("--auth-token");
    expect(kept.args).toContain(sentinel);
    expect(kept.homes[0]).toBe(home);
    expect(kept.homes[1]).toBe(xdg);
  },
);

test.skipIf(process.platform === "win32")(
  "authenticated Argo keeps terminal detection and waits for a negative confirmation",
  async () => {
    const directory = await fakePath();
    await writeExecutable(
      directory,
      "argocd",
      `#!${process.execPath}
if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)
  throw new Error("Lost native terminal");
if (!process.env.ARGOCD_AUTH_TOKEN) throw new Error("Lost authentication");
process.stdout.write("Proceed? ");
process.stdin.once("data", (input) => {
  console.log(input.toString().trim() === "n" ? "declined" : "unexpected answer");
  process.exit(0);
});
`,
    );
    let output = "";
    let answered = false;
    const terminal = new Bun.Terminal({
      cols: 80,
      rows: 24,
      data(term, bytes) {
        output += Buffer.from(bytes).toString();
        if (!answered && output.includes("Proceed? ")) {
          answered = true;
          term.write("n\n");
        }
      },
    });
    const child = Bun.spawn(
      [
        process.execPath,
        path.resolve(import.meta.dir, "../../src/index.ts"),
        "argocd",
        "app",
        "delete",
        "synthetic-app",
      ],
      {
        env: {
          ...Bun.env,
          PATH: `${directory}:/usr/bin:/bin`,
          ARGOCD_AUTH_TOKEN: "synthetic-operator-token",
          ARGOCD_OPTS: "",
        },
        terminal,
        timeout: 5000,
        windowsHide: true,
      },
    );
    try {
      expect(await child.exited).toBe(0);
      expect(answered).toBe(true);
      // Exit can resolve before the final PTY data callback has drained.
      await expect.poll(() => output, { timeout: 1000 }).toContain("declined");
    } finally {
      terminal.close();
    }
  },
);

describe("unsupported commands", () => {
  for (const args of [["gf"], ["pr", "logs"], ["pr", "detect"]]) {
    test(`rejects removed command ${args.join(" ")}`, async () => {
      const directory = await fakePath();
      // `pr` resolves WOODPECKER_TOKEN before dispatch; the dummy value
      // satisfies the broker so the handler's own rejection surfaces.
      const result = await runToolkit(directory, args, "", {
        extraEnv: { WOODPECKER_TOKEN: "test-token" },
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Unknown");
    });
  }

  test("rejects repository overrides for monorepo PR health", async () => {
    const directory = await fakePath();
    const result = await runToolkit(
      directory,
      ["pr", "health", "--repo", "owner/repo"],
      "",
      { extraEnv: { WOODPECKER_TOKEN: "test-token" } },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown option '--repo'");
  });
});

describe.skipIf(process.platform === "win32")(
  "shim recursion and stdin options",
  () => {
    test("strips toolkit shim directories from child PATH so mise fallback never recurses (AI-722)", async () => {
      const customHome = await fakePath();
      const customShimDir = shimDirectory(customHome);
      const defaultShimDir = shimDirectory(os.homedir());
      const miseShimDir = await fakePath();
      const realBinDir = await fakePath();
      await mkdir(customShimDir, { recursive: true });

      // Toolkit shim that would fail loudly if mise ever resolved back into it.
      await writeExecutable(
        customShimDir,
        "woodpecker-cli",
        "#!/bin/sh\nprintf 'RECURSED_INTO_TOOLKIT_SHIM\\n' >&2\nexit 99\n",
      );
      // Simulate mise shim fallback: strip its own dir from PATH and exec the next woodpecker-cli.
      await writeExecutable(
        miseShimDir,
        "woodpecker-cli",
        `#!/bin/sh
NEW_PATH=""
OLD_IFS="$IFS"
IFS=":"
for dir in $PATH; do
  if [ "$dir" != ${JSON.stringify(miseShimDir)} ]; then
    NEW_PATH="\${NEW_PATH:+$NEW_PATH:}$dir"
  fi
done
IFS="$OLD_IFS"
PATH="$NEW_PATH"
export PATH
exec woodpecker-cli "$@"
`,
      );
      await writeExecutable(
        realBinDir,
        "woodpecker-cli",
        String.raw`#!/bin/sh
printf 'args:%s\npath:%s\n' "$*" "$PATH"
`,
      );

      const compositePath = [
        customShimDir,
        defaultShimDir,
        miseShimDir,
        realBinDir,
        "/usr/bin",
        "/bin",
      ].join(path.delimiter);

      expect(
        lookupExecutable("woodpecker-cli", compositePath, customHome),
      ).toBe(path.join(miseShimDir, "woodpecker-cli"));

      const entrypoint = path.resolve(import.meta.dir, "../../src/index.ts");
      const proc = Bun.spawnSync(
        [process.execPath, entrypoint, "woodpecker", "--version"],
        {
          env: {
            ...Bun.env,
            HOME: customHome,
            PATH: compositePath,
            WOODPECKER_TOKEN: "synthetic-token",
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        },
      );
      expect(proc.exitCode).toBe(0);
      expect(proc.stderr.toString()).toBe("");
      const [argsLine = "", pathLine = ""] = proc.stdout
        .toString()
        .trim()
        .split("\n");
      expect(argsLine).toBe("args:--version");
      const childPathEntries = pathLine
        .slice("path:".length)
        .split(path.delimiter);
      expect(childPathEntries).not.toContain(customShimDir);
      expect(childPathEntries).not.toContain(defaultShimDir);
    });

    test("spawnPassthroughInvocation supports stdin: ignore without blocking (AI-552)", async () => {
      const directory = await fakePath();
      await writeExecutable(
        directory,
        "git-spice",
        `#!${process.execPath}
const text = await Bun.stdin.text();
if (text.length !== 0) process.exit(2);
process.exit(0);
`,
      );

      const code = await spawnPassthroughInvocation(
        {
          executable: "git-spice",
          args: ["branch", "merge"],
          env: { ...Bun.env, PATH: `${directory}:/usr/bin:/bin` },
        },
        { stdin: "ignore" },
      );
      expect(code).toBe(0);
    });

    test("forwards GCX_AGENT_MODE=false to gcx subprocess on -o json in agent environments (AI-527)", async () => {
      const directory = await fakePath();
      await writeExecutable(
        directory,
        "gcx",
        `#!/bin/sh
if [ "\${GCX_AGENT_MODE:-}" != "false" ] && [ -n "\${CLAUDECODE:-}" ]; then
  printf '{"class":"hint","summary":"use --json list"}\\n'
fi
printf '{"status":"success","data":{"result":[]}}\\n'
`,
      );
      const result = await runToolkit(
        directory,
        ["prom", "query", "up == 0", "-o", "json"],
        "",
        {
          extraEnv: {
            CLAUDECODE: "1",
            GRAFANA_API_KEY: "synthetic-grafana-token",
          },
        },
      );
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        status: "success",
        data: { result: [] },
      });
    });
  },
);
