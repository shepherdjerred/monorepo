export type Command = {
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly allowedExitCodes?: readonly number[];
};

export type RunCommand = (command: Command) => Promise<void>;

async function pipeThrough(
  prefix: string,
  readable: ReadableStream<Uint8Array>,
  writable: typeof Bun.stdout,
  record?: (text: string) => Promise<void>,
): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of readable) {
    const text = `${prefix} ${decoder.decode(chunk)}`;
    if (record !== undefined) await record(text);
    await writable.write(new TextEncoder().encode(text));
  }
}

export async function run(
  { executable, args, cwd, allowedExitCodes = [0] }: Command,
  record?: (text: string) => Promise<void>,
): Promise<void> {
  const prefix = `[${executable} ${args.join(" ")}]`;
  // Chezmoi needs the attached console to accept answers to conflict prompts.
  // oxlint-disable-next-line custom-rules/require-windows-hide
  const proc = Bun.spawn([executable, ...args], {
    stdin: "inherit",
    stdout: "pipe",
    stderr: "pipe",
    ...(cwd === undefined ? {} : { cwd }),
  });
  await Promise.all([
    pipeThrough(prefix, proc.stdout, Bun.stdout, record),
    pipeThrough(prefix, proc.stderr, Bun.stderr, record),
  ]);
  const exitCode = await proc.exited;
  if (!allowedExitCodes.includes(exitCode)) {
    throw new Error(`${prefix} exited with code ${exitCode.toString()}`);
  }
}
