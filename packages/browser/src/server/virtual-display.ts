const START_TIMEOUT_MS = 15_000;

/**
 * `-displayfd 1` makes Xvfb pick a free display and print its number once it
 * accepts connections. `xvfb-run` instead waits for SIGUSR1, which Xvfb never
 * sends to a parent with process id 1, so it hangs as a container's command.
 */
const XVFB_COMMAND = [
  "Xvfb",
  "-displayfd",
  "1",
  "-screen",
  "0",
  "1920x1080x24",
  "-nolisten",
  "tcp",
] as const;

export type VirtualDisplay = {
  /** The X display name, such as `:99`. */
  readonly display: string;
  /** Resolves with the exit code when the display server ends. */
  readonly exited: Promise<number>;
  readonly stop: () => Promise<void>;
};

async function readFirstLine(
  stream: ReadableStream<Uint8Array>,
): Promise<string | null> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    text += decoder.decode(chunk, { stream: true });
    const end = text.indexOf("\n");
    if (end !== -1) return text.slice(0, end).trim();
  }
  return null;
}

/** Starts an X display server and waits until it accepts connections. */
export async function startVirtualDisplay(
  command: readonly string[] = XVFB_COMMAND,
  timeoutMs: number = START_TIMEOUT_MS,
): Promise<VirtualDisplay> {
  const proc = Bun.spawn([...command], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const stop = async (): Promise<void> => {
    proc.kill();
    await proc.exited;
  };

  const timer = setTimeout(() => {
    proc.kill("SIGKILL");
  }, timeoutMs);
  const line = await readFirstLine(proc.stdout);
  clearTimeout(timer);

  if (line === null || !/^\d+$/u.test(line)) {
    await stop();
    throw new Error(
      `Virtual display did not start within ${String(timeoutMs)} ms (exit code ${String(proc.exitCode)}, output ${JSON.stringify(line)})`,
    );
  }
  return { display: `:${line}`, exited: proc.exited, stop };
}
