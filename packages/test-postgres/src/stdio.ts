export type RunResult = {
  /** Null when a signal ended the process. */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type CommandRunner = (
  argv: readonly string[],
  env?: Readonly<Record<string, string>>,
) => RunResult;

export type SyncStdio = "pipe" | "ignore";

export type SyncStdioOptions = {
  readonly stdin?: SyncStdio | undefined;
  readonly stdout?: SyncStdio | undefined;
  readonly stderr?: SyncStdio | undefined;
};

export function startClusterStdio(
  platform: NodeJS.Platform = process.platform,
): SyncStdioOptions {
  // On Windows, postgres.exe inherits open pipe handles from pg_ctl.exe and
  // keeps Bun.spawnSync blocked until the server exits; pg_ctl -l writes logs.
  return platform === "win32"
    ? { stdin: "ignore", stdout: "ignore", stderr: "ignore" }
    : {};
}
