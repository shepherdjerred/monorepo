export type ExecResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
};

async function readDirectChildPids(pid: number): Promise<number[]> {
  try {
    const child = Bun.spawn(["/usr/bin/pgrep", "-P", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const text = await new Response(child.stdout).text();
    await child.exited;
    return text
      .split(/\s+/u)
      .map((raw) => Number(raw.trim()))
      .filter((parsed) => Number.isInteger(parsed) && parsed > 0);
  } catch {
    return [];
  }
}

async function collectDescendantPids(rootPid: number): Promise<number[]> {
  const seen = new Set<number>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined) continue;
    const children = await readDirectChildPids(pid);
    for (const childPid of children) {
      if (!seen.has(childPid)) {
        seen.add(childPid);
        queue.push(childPid);
      }
    }
  }
  return [...seen];
}

function killPidForce(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already exited or permission denied
  }
}

async function terminateProcessTree(
  rootPid: number,
  killRoot: () => void,
): Promise<void> {
  try {
    const descendants = await collectDescendantPids(rootPid);
    for (const pid of descendants.toReversed()) {
      killPidForce(pid);
    }
    killPidForce(rootPid);
  } finally {
    try {
      killRoot();
    } catch {
      // already exited
    }
  }
}

async function cancelReaderQuietly(reader: {
  cancel: () => Promise<void>;
}): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // stream already closed
  }
}

async function readStreamWithCancel(
  stream: ReadableStream<Uint8Array> | null,
  kind: "stdout" | "stderr",
  registerCancel: (cancel: () => void) => void,
  onChunk?: (stream: "stdout" | "stderr", chunk: string) => void,
): Promise<string> {
  if (stream === null) return "";
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  const streamState = { cancelled: false };
  registerCancel(() => {
    streamState.cancelled = true;
    void cancelReaderQuietly(reader);
  });

  let collected = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || streamState.cancelled) break;
      const text = decoder.decode(value, { stream: true });
      collected += text;
      onChunk?.(kind, text);
    }
  } catch {
    // stream cancelled or closed on forced termination
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
  const trailing = decoder.decode();
  if (trailing !== "") {
    collected += trailing;
    onChunk?.(kind, trailing);
  }
  return collected;
}

export async function runManagedProcess(options: {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly onChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
}): Promise<ExecResult> {
  const started = Date.now();
  const proc = Bun.spawn([...options.argv], {
    cwd: options.cwd,
    env: options.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  const cancelFns: (() => void)[] = [];
  const runState = { timedOut: false, aborted: false };
  let resolveForceExit: ((code: number) => void) | null = null;
  const forceExitPromise = new Promise<number>((resolve) => {
    resolveForceExit = resolve;
  });

  const forceTerminate = (reason: "timeout" | "abort") => {
    if (reason === "timeout") runState.timedOut = true;
    else runState.aborted = true;
    for (const cancel of cancelFns) cancel();
    void terminateProcessTree(proc.pid, () => {
      proc.kill("SIGKILL");
    });
    // Guarantee bounded return even if a child is stuck in uninterruptible macOS TCC wait.
    setTimeout(() => {
      resolveForceExit?.(reason === "timeout" ? 124 : 130);
    }, 350);
  };

  const timer = setTimeout(() => {
    forceTerminate("timeout");
  }, options.timeoutMs);

  const onAbort = () => {
    forceTerminate("abort");
  };
  if (options.signal?.aborted === true) {
    forceTerminate("abort");
  } else {
    options.signal?.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const [stdout, rawStderr, exitCode] = await Promise.all([
      readStreamWithCancel(
        proc.stdout,
        "stdout",
        (fn) => {
          cancelFns.push(fn);
        },
        options.onChunk,
      ),
      readStreamWithCancel(
        proc.stderr,
        "stderr",
        (fn) => {
          cancelFns.push(fn);
        },
        options.onChunk,
      ),
      Promise.race([proc.exited, forceExitPromise]),
    ]);
    const timeoutHint = runState.timedOut
      ? `\n[iris: command timed out after ${String(options.timeoutMs)}ms and its process tree was terminated. On macOS, reading TCC-protected folders like ~/Documents or ~/Desktop without approval can hang indefinitely.]`
      : runState.aborted
        ? "\n[iris: command aborted]"
        : "";
    return {
      exitCode: runState.timedOut ? 124 : exitCode,
      stdout,
      stderr: `${rawStderr}${timeoutHint}`.trim(),
      durationMs: Date.now() - started,
      timedOut: runState.timedOut,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
