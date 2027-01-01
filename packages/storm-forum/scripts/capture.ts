/** Runs a command and returns what it printed and its exit code. */
export async function capture(
  command: string[],
  env: Record<string, string | undefined> = Bun.env,
) {
  const child = Bun.spawn(command, {
    env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}
