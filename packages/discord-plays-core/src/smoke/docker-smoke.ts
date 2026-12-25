import { tmpdir } from "node:os";

const EXPECTED_FAILURE_PATTERNS = [
  "tokeninvalid",
  "401",
  "unauthorized",
  "invalid token",
  "used disallowed intents",
];

type DockerSmokeOptions = {
  readonly image: string;
  readonly containerPrefix: string;
  readonly configToml: string;
  readonly configDestPath: string;
  readonly extraEnv?: readonly string[];
  readonly timeoutMs?: number;
  readonly preCheck?: (
    sh: (
      cmd: string[],
    ) => Promise<{ code: number; stdout: string; stderr: string }>,
  ) => Promise<void>;
};

async function runCommand(
  cmd: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  return { code, stdout, stderr };
}

export async function runDockerSmokeTest(
  options: DockerSmokeOptions,
): Promise<void> {
  const container = `${options.containerPrefix}-${String(process.pid)}`;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const dir = `${tmpdir()}/${container}`;
  const configPath = `${dir}/config.toml`;
  await Bun.write(configPath, options.configToml);

  const removeContainer = async () => {
    await runCommand(["docker", "rm", "-f", container]);
  };

  try {
    await removeContainer();
    await options.preCheck?.(runCommand);

    // docker cp streams the config through the daemon API instead of a host
    // bind mount — in CI the daemon is a dind sidecar that cannot see this
    // container's filesystem.
    const envArgs = [
      "-e",
      "ERRORS_DSN=",
      "-e",
      "BUGSINK_DSN=",
      ...(options.extraEnv ?? []).flatMap((entry) => ["-e", entry]),
    ];
    const create = await runCommand([
      "docker",
      "create",
      "--name",
      container,
      ...envArgs,
      options.image,
    ]);
    if (create.code !== 0) {
      throw new Error(`docker create failed:\n${create.stderr}`);
    }
    const cp = await runCommand([
      "docker",
      "cp",
      configPath,
      `${container}:${options.configDestPath}`,
    ]);
    if (cp.code !== 0) {
      throw new Error(`docker cp failed:\n${cp.stderr}`);
    }

    const proc = Bun.spawn(["docker", "start", "--attach", container], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });

    const timer = setTimeout(() => {
      void runCommand(["docker", "stop", "-t", "2", container]);
    }, timeoutMs);

    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    clearTimeout(timer);

    const combined = `${stdout}\n${stderr}`.toLowerCase();
    const matched = EXPECTED_FAILURE_PATTERNS.find((p) => combined.includes(p));

    if (matched !== undefined) {
      console.error(
        `Smoke test passed: reached Discord auth and failed as expected (matched "${matched}").`,
      );
      return;
    }

    if (code === 0 || code === 137 || code === 143) {
      console.error(
        `Smoke test passed: image booted cleanly (exit ${String(code)}).`,
      );
      return;
    }

    throw new Error(
      `Smoke test failed: unexpected exit ${String(code)} with no expected auth error.\n\n` +
        `stdout:\n${stdout}\n\nstderr:\n${stderr}`,
    );
  } finally {
    await removeContainer();
    Bun.spawnSync(["rm", "-rf", dir], { windowsHide: true });
  }
}
