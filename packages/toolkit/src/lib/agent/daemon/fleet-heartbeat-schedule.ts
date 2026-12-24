export type FleetHeartbeatResult = {
  readonly sent: boolean;
  readonly status?: number | undefined;
  readonly reason?: string | undefined;
  /** What went wrong, for a log. It varies between equal failures. */
  readonly detail?: string | undefined;
};

export const FLEET_HEARTBEAT_INTERVAL_MS = 60 * 60 * 1000;
/** Generous, because the first credential read of a day goes to 1Password. */
const FLEET_HEARTBEAT_LIMIT_MS = 2 * 60 * 1000;

function describe(result: FleetHeartbeatResult): string {
  const status = result.status === undefined ? "" : ` ${String(result.status)}`;
  const detail = result.detail === undefined ? "" : `: ${result.detail}`;
  return `${result.reason ?? "unknown"}${status}${detail}`;
}

/**
 * Reports this host to the LLM gateway about once an hour, from the agent
 * daemon's existing loop. Recurring work belongs in Temporal, not in timers of
 * our own, but a Temporal worker cannot see this machine's PATH, proxy settings
 * or CA file, nor notice that the machine went silent. The daemon already runs
 * on the host, so its loop decides when a report is due.
 *
 * The returned function is called on every tick. It returns at once and never
 * throws: a report runs beside the loop, one at a time. One that hangs is
 * abandoned at the limit, so it cannot hold up the next. A failure is logged
 * when it starts or changes, and once more when it ends.
 */
export function createFleetHeartbeatSchedule(options: {
  /** Aborted at the limit; what it does after that is ignored. */
  readonly send: (signal: AbortSignal) => Promise<FleetHeartbeatResult>;
  readonly log: (line: string) => void;
  readonly now?: (() => number) | undefined;
  readonly intervalMs?: number | undefined;
  readonly limitMs?: number | undefined;
}): () => void {
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? FLEET_HEARTBEAT_INTERVAL_MS;
  let dueAt = Number.NEGATIVE_INFINITY;
  let running = false;
  /** The failure logged last, without the details that vary; null when well. */
  let failure: string | null = null;

  const note = (next: string | null, text: string): void => {
    if (next === failure) return;
    failure = next;
    options.log(`fleet heartbeat ${text}`);
  };

  const run = async (): Promise<void> => {
    const limitMs = options.limitMs ?? FLEET_HEARTBEAT_LIMIT_MS;
    const limit = new AbortController();
    const expired = Promise.withResolvers<FleetHeartbeatResult>();
    const timer = setTimeout(() => {
      limit.abort();
      expired.resolve({ sent: false, reason: "gave_up" });
    }, limitMs);
    timer.unref();
    try {
      // The race also ends when `send` ignores its signal and never settles.
      const result = await Promise.race([
        options.send(limit.signal),
        expired.promise,
      ]);
      if (result.sent) {
        note(null, "recovered");
      } else {
        note(
          `${result.reason ?? "unknown"} ${String(result.status)}`,
          `failed: ${describe(result)}`,
        );
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      note("threw", `failed: ${message}`);
    } finally {
      clearTimeout(timer);
      running = false;
    }
  };

  return () => {
    const at = now();
    if (running || at < dueAt) return;
    dueAt = at + intervalMs;
    running = true;
    void run();
  };
}
