import { fileURLToPath } from "node:url";

export class FileLockError extends Error {
  constructor(readonly kind: "busy" | "unavailable" | "lost") {
    super(`Media filesystem lock ${kind}`);
    this.name = "FileLockError";
  }
}

/** Requires Python3 on macOS/Linux. Lock files remain in place; ownership is held by the kernel. */
export async function withAdvisoryLock<T>(
  path: string,
  action: (assertHeld: () => void) => Promise<T>,
): Promise<T> {
  return await withLockHelper([path], action);
}

/** Exact existing lock files, in caller order; bounded descriptors per child. */
export async function withAdvisoryLocks<T>(
  paths: readonly string[],
  action: (assertHeld: () => void) => Promise<T>,
): Promise<T> {
  if (
    paths.length === 0 ||
    paths.some((path) => path.length === 0) ||
    new Set(paths).size !== paths.length
  )
    throw new FileLockError("unavailable");
  const enter = async (
    offset: number,
    held: readonly (() => void)[],
  ): Promise<T> => {
    if (offset === paths.length) {
      const assertHeld = () => {
        for (const check of held) check();
      };
      assertHeld();
      const result = await action(assertHeld);
      assertHeld();
      return result;
    }
    const chunk = paths.slice(offset, offset + 128);
    return await withLockHelper(chunk, (assertHeld) =>
      enter(offset + chunk.length, [...held, assertHeld]),
    );
  };
  return await enter(0, []);
}

async function withLockHelper<T>(
  paths: readonly string[],
  action: (assertHeld: () => void) => Promise<T>,
): Promise<T> {
  const resolvedHelper = fileURLToPath(
    new URL("lock-helper.py", import.meta.url),
  );
  const helper = resolvedHelper.startsWith("/$bunfs/")
    ? "/app/packages/media/src/filesystem/lock-helper.py"
    : resolvedHelper;
  const first = paths[0];
  if (first === undefined) throw new FileLockError("unavailable");
  const batch = paths.length > 1;
  let child: Bun.Subprocess<"pipe", "pipe", "ignore">;
  try {
    child = Bun.spawn(
      ["python3", "-I", "-u", helper, batch ? "--batch" : first],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        // Python is a system runtime prerequisite; the helper inherits no application credentials.
        env: {},
        windowsHide: true,
      },
    );
  } catch {
    throw new FileLockError("unavailable");
  }
  let lost = false;
  const exited = (async () => {
    await child.exited;
    lost = true;
  })();
  const stdoutReader = child.stdout.getReader();
  try {
    const decoder = new TextDecoder();
    let buffer = "";
    const readLocked = async (): Promise<void> => {
      for (;;) {
        const { done, value } = await stdoutReader.read();
        if (done) {
          const code = await child.exited;
          throw new FileLockError(code === 3 ? "busy" : "unavailable");
        }
        buffer += decoder.decode(value, { stream: true });
        if (buffer === "locked\n") return;
        if (buffer.length > 32) throw new FileLockError("unavailable");
      }
    };
    if (batch) {
      try {
        void child.stdin.write(`${JSON.stringify(paths)}\n`);
        void child.stdin.flush();
      } catch {
        throw new FileLockError("unavailable");
      }
    }
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        reject(new FileLockError("unavailable"));
      }, 5000);
    });
    try {
      await Promise.race([readLocked(), timeoutPromise]);
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
    const assertHeld = () => {
      if (lost || child.exitCode !== null || child.signalCode !== null)
        throw new FileLockError("lost");
    };
    assertHeld();
    return await action(assertHeld);
  } finally {
    try {
      await stdoutReader.cancel();
    } catch {
      // Stream may already be closed.
    }
    try {
      void child.stdin.end();
    } catch {
      // Stdin may already be closed.
    }
    child.kill("SIGTERM");
    await exited;
  }
}
