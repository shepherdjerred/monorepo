import { spawn } from "node:child_process";

export type SubprocessResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

function resolveWindowsCmdTarget(
  executable: string | undefined,
): string | undefined {
  if (executable === undefined || process.platform !== "win32") {
    return undefined;
  }
  if (/\.(?:cmd|bat)$/iu.test(executable)) {
    return executable;
  }
  const resolved = Bun.which(executable);
  if (resolved !== null && /\.(?:cmd|bat)$/iu.test(resolved)) {
    return resolved;
  }
  return undefined;
}

function quoteWin32Arg(arg: string): string {
  if (arg.includes("\0") || arg.includes("\r") || arg.includes("\n")) {
    throw new Error("Unsupported control character in subprocess argument");
  }
  return `"${arg.replaceAll(/(\\*)"/gu, String.raw`$1$1\"`).replaceAll(/(\\+)$/gu, "$1$1")}"`;
}

async function readStreamText(
  stream: AsyncIterable<Uint8Array>,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function runWindowsCmdSubprocess(
  cmdTarget: string,
  args: readonly string[],
  signal: AbortSignal,
  onLine?: (line: string) => void,
): Promise<SubprocessResult> {
  signal.throwIfAborted();
  if (
    (cmdTarget.includes("/") || cmdTarget.includes("\\")) &&
    !(await Bun.file(cmdTarget).exists())
  ) {
    throw new Error(`Executable not found: ${cmdTarget}`);
  }
  const commandLine = `"${[cmdTarget, ...args].map((arg) => quoteWin32Arg(arg)).join(" ")}"`;
  const child = spawn(
    Bun.env["ComSpec"] ?? "cmd.exe",
    ["/d", "/s", "/c", commandLine],
    {
      windowsVerbatimArguments: true,
      stdio: ["ignore", "pipe", "pipe"],
      signal,
      windowsHide: true,
    },
  );
  const exitPromise = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      resolve(code ?? 1);
    });
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    onLine === undefined
      ? readStreamText(child.stdout)
      : readLines(child.stdout, onLine),
    readStreamText(child.stderr),
    exitPromise,
  ]);
  return { stdout, stderr, exitCode };
}

/** Run a piped subprocess while draining both output streams concurrently. */
export async function runSubprocess(
  command: string[],
  signal: AbortSignal,
  onLine?: (line: string) => void,
): Promise<SubprocessResult> {
  const cmdTarget = resolveWindowsCmdTarget(command[0]);
  if (cmdTarget !== undefined) {
    return await runWindowsCmdSubprocess(
      cmdTarget,
      command.slice(1),
      signal,
      onLine,
    );
  }
  const proc = Bun.spawn(command, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    signal,
    env: Bun.env,
    windowsHide: true,
  });
  const output = await Promise.all([
    onLine === undefined
      ? new Response(proc.stdout).text()
      : readLines(proc.stdout, onLine),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return {
    stdout: output[0],
    stderr: output[1],
    exitCode: output[2],
  };
}

async function readLines(
  stream: AsyncIterable<Uint8Array>,
  onLine: (line: string) => void,
): Promise<string> {
  let pending = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      onLine(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending !== "") onLine(pending);
  return "";
}
