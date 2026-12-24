/**
 * Subprocess seam: argv and extra environment in, exit plus captured streams
 * out. `extraEnvironment` carries the service-account token to `op` only.
 */
export type CredentialRun = (
  argv: string[],
  extraEnvironment?: Readonly<Record<string, string>>,
) => Promise<{ exit: number; stdout: string; stderr: string }>;

/**
 * Runs a credential command. Aborting `signal` ends its child and starts no
 * more. Only `op` children receive the service-account token.
 */
export function credentialRunner(
  signal: AbortSignal | undefined,
): CredentialRun {
  return async (argv, extraEnvironment = {}) => {
    signal?.throwIfAborted();
    const env = { ...Bun.env };
    delete env["OP_SERVICE_ACCOUNT_TOKEN"];
    const child = Bun.spawn(argv, {
      env: { ...env, ...extraEnvironment },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      ...(signal === undefined ? {} : { signal, killSignal: "SIGKILL" }),
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exit, stdout, stderr };
  };
}
