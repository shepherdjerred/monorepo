export type CommandRunOptions = {
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly stdin?: string | undefined;
  readonly timeoutMs?: number | undefined;
};

export type CommandRunResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type CommandRunner = (
  argv: readonly string[],
  options?: CommandRunOptions,
) => Promise<CommandRunResult>;

async function safeText(textPromise: Promise<string>): Promise<string> {
  try {
    return await textPromise;
  } catch {
    return "";
  }
}

async function emptyAfter(ms: number): Promise<string> {
  await Bun.sleep(ms);
  return "";
}

function settledText(textPromise: Promise<string>): Promise<string> {
  return Promise.race([safeText(textPromise), emptyAfter(1000)]);
}

export const defaultCommandRunner: CommandRunner = async (argv, options) => {
  if (argv.length === 0) {
    return { exitCode: 127, stdout: "", stderr: "empty command" };
  }
  const child = Bun.spawn([...argv], {
    ...(options?.env === undefined
      ? {}
      : { env: { ...Bun.env, ...options.env } }),
    stdin:
      options?.stdin === undefined
        ? "ignore"
        : new TextEncoder().encode(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const state = { timedOut: false };
  const timeoutMs = options?.timeoutMs;
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          state.timedOut = true;
          child.kill();
        }, timeoutMs);
  try {
    const stdoutPromise = new Response(child.stdout).text();
    const stderrPromise = new Response(child.stderr).text();
    const exitCode = await child.exited;
    const [stdout, stderr] = state.timedOut
      ? await Promise.all([
          settledText(stdoutPromise),
          settledText(stderrPromise),
        ])
      : await Promise.all([stdoutPromise, stderrPromise]);
    if (state.timedOut) {
      return {
        exitCode: 124,
        stdout,
        stderr:
          stderr.length > 0
            ? stderr
            : `command timed out after ${String(timeoutMs)}ms`,
      };
    }
    return { exitCode, stdout, stderr };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};
