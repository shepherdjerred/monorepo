/** Only process transport is shared; CLI inputs and privacy assertions stay local. */
export async function runCorpusCommand(
  packageRoot: string,
  script: string,
  args: readonly string[],
) {
  const child = Bun.spawn(["bun", "--no-install", script, ...args], {
    cwd: packageRoot,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(3000),
    windowsHide: true,
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return {
    code: child.signalCode === null ? exitCode : null,
    stdout,
    stderr,
  };
}
