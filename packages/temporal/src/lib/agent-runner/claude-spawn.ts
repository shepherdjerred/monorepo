import { Readable, Writable } from "node:stream";

type ProcessListener =
  | ((code: number | null, signal: NodeJS.Signals | null) => void)
  | ((error: Error) => void);

type ClaudeSpawnOptions = {
  cwd?: string;
  env: Record<string, string | undefined>;
  signal: AbortSignal;
};

export function spawnClaudeProcess(
  command: string,
  args: readonly string[],
  options: ClaudeSpawnOptions,
) {
  const child = Bun.spawn([command, ...args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: options.env,
    signal: options.signal,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const exitListeners = new Set<ProcessListener>();
  const errorListeners = new Set<ProcessListener>();
  const onceWrappers = new Map<ProcessListener, ProcessListener>();
  let killed = false;

  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      try {
        void child.stdin.write(
          chunk instanceof Uint8Array ? chunk : Buffer.from(chunk),
        );
        callback();
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)));
      }
    },
    final(callback) {
      void (async () => {
        try {
          await child.stdin.end();
          callback();
        } catch (error) {
          callback(error instanceof Error ? error : new Error(String(error)));
        }
      })();
    },
  });
  const stdout = Readable.from(child.stdout);

  void (async () => {
    const code = await child.exited;
    const signal =
      typeof child.signalCode === "string" ? child.signalCode : null;
    for (const listener of exitListeners) {
      Reflect.apply(listener, undefined, [
        signal === null ? code : null,
        signal,
      ]);
    }
  })();

  const listenersFor = (event: "exit" | "error") =>
    event === "exit" ? exitListeners : errorListeners;

  return {
    stdin,
    stdout,
    get killed() {
      return killed || child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return typeof child.signalCode === "string" ? child.signalCode : null;
    },
    kill(signal: NodeJS.Signals) {
      killed = true;
      child.kill(signal);
      return true;
    },
    on(event: "exit" | "error", listener: ProcessListener) {
      listenersFor(event).add(listener);
    },
    once(event: "exit" | "error", listener: ProcessListener) {
      const target = listenersFor(event);
      const wrapped: ProcessListener = (...eventArgs: unknown[]) => {
        target.delete(wrapped);
        onceWrappers.delete(listener);
        Reflect.apply(listener, undefined, eventArgs);
      };
      onceWrappers.set(listener, wrapped);
      target.add(wrapped);
    },
    off(event: "exit" | "error", listener: ProcessListener) {
      const target = listenersFor(event);
      target.delete(listener);
      const wrapped = onceWrappers.get(listener);
      if (wrapped !== undefined) {
        target.delete(wrapped);
        onceWrappers.delete(listener);
      }
    },
  };
}
