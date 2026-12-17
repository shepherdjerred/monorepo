import path from "node:path";

const packageRoot = path.join(import.meta.dirname, "..");

function run(
  command: readonly string[],
  env: Record<string, string> = {},
): string {
  const result = Bun.spawnSync([...command], {
    cwd: packageRoot,
    env: { ...Bun.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (!result.success) {
    throw new Error(
      `${command.join(" ")} exited ${String(result.exitCode)}: ${stderr === "" ? stdout : stderr}`,
    );
  }
  return stdout;
}

/**
 * A throwaway PostgreSQL for the image smoke, listening only on a Unix
 * socket inside `root` so concurrent smoke stages cannot collide.
 */
export function startSmokePostgres(root: string): {
  readonly databaseUrl: string;
  readonly stop: () => Promise<void>;
} {
  const pgConfig = run(["pg_config", "--bindir"]);
  const binDir = pgConfig.trim();
  const dataDir = path.join(root, "pg");
  run([
    path.join(binDir, "initdb"),
    "-D",
    dataDir,
    "-U",
    "postgres",
    "--auth=trust",
    "--no-locale",
    "--encoding=UTF8",
  ]);
  run([
    path.join(binDir, "pg_ctl"),
    "-D",
    dataDir,
    "-w",
    "-t",
    "30",
    "-l",
    path.join(root, "pg.log"),
    "-o",
    `-c listen_addresses= -c unix_socket_directories=${root}`,
    "start",
  ]);
  return {
    databaseUrl: `postgres://postgres@localhost/postgres?host=${root}`,
    stop: () => {
      run([path.join(binDir, "pg_ctl"), "-D", dataDir, "-m", "fast", "stop"]);
      return Promise.resolve();
    },
  };
}

export function runPackageCommand(
  command: readonly string[],
  env: Record<string, string>,
): Promise<string> {
  return Promise.resolve(run(command, env));
}
