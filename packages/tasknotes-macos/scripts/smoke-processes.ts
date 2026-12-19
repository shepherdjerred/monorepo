/** How long it gets to exit after SIGTERM before we call the run loop hung. */
const shutdownMs = 5000;

export type SmokeProcess = {
  pid: number;
  uid: number;
  startedAt: string;
  command: string;
};

/** Full argv is queried only for the exact executable; never log process tables. */
export function parseProcessTable(stdout: string): readonly SmokeProcess[] {
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const match =
        /^\s*(\d+)\s+(-?\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S.*)$/.exec(
          line,
        );
      if (!match) throw new Error("Malformed process identity snapshot");
      const pid = Number(match[1]);
      // macOS ps prints some uint32_t UIDs as signed values (nobody is -2).
      // Normalize that representation to the unsigned value returned by getuid.
      const rawUID = Number(match[2]);
      const uid = rawUID < 0 ? rawUID + 4_294_967_296 : rawUID;
      const startedAt = match[3];
      const command = match[4];
      if (
        startedAt === undefined ||
        command === undefined ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        !Number.isSafeInteger(rawUID) ||
        rawUID < -2_147_483_648 ||
        rawUID > 4_294_967_295
      )
        throw new Error("Invalid process identity snapshot");
      return { pid, uid, startedAt, command };
    });
}

type SmokeProcessRuntime = {
  snapshot: () => Promise<readonly SmokeProcess[]>;
  executableMatches: (pid: number) => Promise<boolean>;
  signal: (pid: number) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export class SmokeShutdownWedgedError extends Error {}

/** Pins each lifetime; baseline copies, other argv and reused PIDs are excluded. */
export class OwnedSmokeProcesses {
  private readonly lifetimes = new Map<number, string>();
  constructor(
    private readonly runtime: SmokeProcessRuntime,
    private readonly command: string,
    private readonly uid: number,
    private readonly baseline: ReadonlySet<number>,
  ) {}

  async current(): Promise<readonly SmokeProcess[]> {
    const snapshot = await this.runtime.snapshot();
    return snapshot.filter((record) => {
      if (
        record.uid !== this.uid ||
        record.command !== this.command ||
        this.baseline.has(record.pid)
      )
        return false;
      const lifetime = this.lifetimes.get(record.pid);
      if (lifetime !== undefined && lifetime !== record.startedAt) return false;
      this.lifetimes.set(record.pid, record.startedAt);
      return true;
    });
  }

  async shutdown(): Promise<void> {
    for (const record of await this.current()) {
      if (!(await this.runtime.executableMatches(record.pid)))
        throw new Error(
          "Cannot verify owned Release smoke executable before cleanup",
        );
      // Revalidate after the executable query, immediately before signaling.
      const stillOwned = await this.current();
      if (
        !stillOwned.some(
          (current) =>
            current.pid === record.pid &&
            current.startedAt === record.startedAt,
        )
      )
        continue;
      this.runtime.signal(record.pid);
    }
    const deadline = this.runtime.now() + shutdownMs;
    while (this.runtime.now() < deadline) {
      const remaining = await this.current();
      if (remaining.length === 0) return;
      await this.runtime.sleep(200);
    }
    throw new SmokeShutdownWedgedError(
      `the app did not exit within ${String(shutdownMs / 1000)}s of SIGTERM, so its run loop is wedged. Left running deliberately rather than SIGKILLed, so it can be inspected.`,
    );
  }
}

/** Cleanup all ordinary exits, preserving an already-proven shutdown wedge. */
export async function withSmokeCleanup(
  action: () => Promise<void>,
  cleanup: () => Promise<void>,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof SmokeShutdownWedgedError) throw error;
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Release smoke failed and owned cleanup failed",
        { cause: cleanupError },
      );
    }
    throw error;
  }
  await cleanup();
}

/** Cancellation cannot outrun a Launch Services command already in flight. */
export class SmokeLaunchGate {
  private cancelled = false;
  private settled: Promise<void> | undefined;
  constructor(
    private readonly start: () => Promise<unknown>,
    private readonly adoptionWindow: () => Promise<void>,
  ) {}

  async launch(): Promise<void> {
    if (this.cancelled) throw new Error("Release smoke launch was cancelled");
    const started = this.start();
    this.settled = this.afterStart(started);
    await started;
  }

  /** A failed start is surfaced by `launch`; the adoption window still runs. */
  private async afterStart(started: Promise<unknown>): Promise<void> {
    try {
      await started;
    } catch {
      // `launch` awaits the same promise and reports this failure itself.
    }
    await this.adoptionWindow();
  }

  cancel(): void {
    this.cancelled = true;
  }
  async settle(): Promise<void> {
    await this.settled;
  }
}

export type ExecutableMappingInspection = {
  pid: number;
  status: number;
  signal: string | null;
  timedOut: boolean;
  elapsedMs: number;
  budgetMs: number;
  pidMatches: boolean;
  pathMatches: boolean;
};

/** The inspector budget is separate from the app's post-SIGTERM deadline. */
export async function inspectExecutableMapping(
  pid: number,
  executable: string,
): Promise<ExecutableMappingInspection> {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !executable.startsWith("/"))
    throw new Error("Invalid executable inspection target");
  const budgetMs = 5000;
  const deadline = new AbortController();
  const started = performance.now();
  const child = Bun.spawn(
    [
      "/usr/sbin/lsof",
      "-a",
      "-p",
      pid.toString(),
      "-d",
      "txt",
      "-Fn",
      "--",
      executable,
    ],
    {
      stdout: "pipe",
      stderr: "ignore",
      signal: deadline.signal,
      // This is only the spawned read-only lsof inspector, never the app PID.
      killSignal: "SIGKILL",
      windowsHide: true,
    },
  );
  const timer = setTimeout(() => {
    deadline.abort();
  }, budgetMs);
  try {
    const [stdout, status] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    return {
      pid,
      status,
      signal: child.signalCode === null ? null : String(child.signalCode),
      timedOut: deadline.signal.aborted,
      elapsedMs: Math.round(performance.now() - started),
      budgetMs,
      pidMatches: stdout.split("\n").includes(`p${pid.toString()}`),
      pathMatches: stdout.split("\n").includes(`n${executable}`),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function executableMappingMatches(
  inspection: ExecutableMappingInspection,
): boolean {
  if (
    inspection.timedOut ||
    inspection.signal !== null ||
    (inspection.status !== 0 && inspection.status !== 1)
  )
    throw new Error(
      `Cannot inspect Release smoke executable mapping (${JSON.stringify(inspection)})`,
    );
  return (
    inspection.status === 0 && inspection.pidMatches && inspection.pathMatches
  );
}
