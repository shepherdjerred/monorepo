export async function runPhp(
  args: readonly string[],
  cwd = "/app/forum",
  timeoutMs = 90_000,
  stdin?: string,
): Promise<string> {
  const command =
    args[0] === "cmd.php"
      ? ["/opt/storm-forum/runtime/command.php", ...args.slice(1)]
      : args;
  const child = Bun.spawn(["php", ...command], {
    cwd,
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code === 65 && args[0] === "cmd.php" && args[1] === "storm:announce") {
    throw new InvalidForumAnnouncementError();
  }
  if (
    code !== 0 ||
    /An exception occurred:|Fatal error:|An unexpected error occurred|Command .* is not defined/.test(
      stdout + stderr,
    )
  ) {
    // Native exception messages can contain DSNs. Expose only operation and status.
    throw new PhpOperationError(
      args[0] ?? "unknown",
      code,
      stdout.length + stderr.length,
    );
  }
  return stdout;
}
/** A PHP subprocess returned a non-zero exit code or emitted a fatal error marker. */
export class PhpOperationError extends Error {
  readonly exitCode: number;
  readonly operation: string;

  constructor(operation: string, exitCode: number, diagnosticBytes: number) {
    super(
      `PHP operation ${operation} failed (${String(exitCode)}); captured ${String(diagnosticBytes)} diagnostic bytes`,
    );
    this.name = "PhpOperationError";
    this.operation = operation;
    this.exitCode = exitCode;
  }
}
/** The native announcement command rejected its request before publication. */
export class InvalidForumAnnouncementError extends Error {
  constructor() {
    super("Native forum announcement validation rejected the request");
    this.name = "InvalidForumAnnouncementError";
  }
}
