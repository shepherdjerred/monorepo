export const PS_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

type RunPsOptions = {
  encoding: BufferEncoding;
  maxBuffer?: number;
};

function defaultRunPs(
  file: string,
  args: readonly string[],
  options: RunPsOptions,
): string {
  const result = Bun.spawnSync([file, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    ...(options.maxBuffer === undefined
      ? {}
      : { maxBuffer: options.maxBuffer }),
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `${file} ${args.join(" ")} failed (${String(result.exitCode)}): ${result.stderr.toString(options.encoding)}`,
    );
  }
  return result.stdout.toString(options.encoding);
}

export function parseOwnedLockHelpers(
  output: string,
  parentPid = process.pid,
): number[] {
  return output.split("\n").flatMap((row) => {
    const ids = /^(\d+)\s+(\d+)\s/u.exec(row.trim());
    return ids?.[1] !== undefined &&
      Number(ids[2]) === parentPid &&
      row.includes("lock-helper.py")
      ? [Number(ids[1])]
      : [];
  });
}

export function ownedLockHelpers(
  runPs: (
    file: string,
    args: readonly string[],
    options: RunPsOptions,
  ) => string = defaultRunPs,
  parentPid = process.pid,
): number[] {
  return parseOwnedLockHelpers(
    runPs("ps", ["-axo", "pid=,ppid=,args="], {
      encoding: "utf8",
      maxBuffer: PS_MAX_BUFFER_BYTES,
    }),
    parentPid,
  );
}

export async function waitForStdoutMarker(options: {
  stdout: ReadableStream<Uint8Array>;
  marker: string;
  timeoutMs: number;
  eofMessage: string;
  timeoutMessage: string;
}): Promise<void> {
  const reader = options.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const readLoop = async (): Promise<void> => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error(options.eofMessage);
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes(options.marker)) return;
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(options.timeoutMessage));
    }, options.timeoutMs);
  });
  try {
    await Promise.race([readLoop(), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    try {
      await reader.cancel();
    } catch {
      // Stream may already be closed.
    }
  }
}
