/**
 * Only wait for the launcher. The worker reports any later failure to Herdr.
 * @param {(command: string, args: string[], options?: {cwd: string}) => Promise<{code: number, stderr: string}>} exec
 * @param {string} home
 * @param {string | undefined} platform
 * @param {object} request
 */
export function launchWorker(exec, home, platform, request) {
  const json = JSON.stringify(request);
  const worker = `${home}/bin/herdr-new-worktree`;
  if (platform !== "windows") {
    return exec("sh", [
      "-c",
      'test -x "$0" || exit 1; nohup "$0" "$1" >/dev/null 2>&1 &',
      worker,
      json,
    ]);
  }
  // Windows Bun kills attached children on exit. Inheriting a Herdr pipe
  // would also make exec wait for checkout and agent startup.
  return exec(
    "bun",
    [
      "-e",
      `const [, worker, request] = Bun.argv;
       if (!(await Bun.file(worker).exists())) throw Error("Missing worktree worker");
       Bun.spawn([process.execPath, worker, "--request-env"], {
         env: { ...process.env, HERDR_WORKTREE_REQUEST: request },
         stdin: "ignore", stdout: "ignore", stderr: "ignore",
         detached: true, windowsHide: true
       }).unref();`,
      "--",
      `${worker}.ts`,
      json,
    ],
    { cwd: home },
  );
}
