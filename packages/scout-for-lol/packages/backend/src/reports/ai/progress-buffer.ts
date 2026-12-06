import {
  ReportAiStreamEventSchema,
  type ReportAiStreamEvent,
} from "@scout-for-lol/data";

export type ReportAiProgressDatabase = {
  scoutInteractiveRun: {
    update: (args: {
      where: { id: string };
      data: { partialOutput: string | null; trace: string };
    }) => Promise<unknown>;
  };
};

export type ReportAiProgressBuffer = {
  /** Validate and buffer one event in memory without writing to Postgres. */
  readonly record: (event: ReportAiStreamEvent) => ReportAiStreamEvent;
  /** Flush buffered partialOutput and trace to Postgres if anything changed. */
  readonly flush: (database?: ReportAiProgressDatabase) => Promise<void>;
  /** Number of buffered draft_delta characters accumulated so far. */
  readonly partialLength: () => number;
  /** Number of buffered stream events accumulated so far. */
  readonly eventCount: () => number;
};

/**
 * Buffers Report AI stream events and partial draft text in memory so writes
 * to `ScoutInteractiveRun` happen on the Temporal heartbeat interval and at
 * completion rather than on every streamed token.
 */
export function createReportAiProgressBuffer(
  runId: string,
  defaultDatabase: ReportAiProgressDatabase,
): ReportAiProgressBuffer {
  const events: ReportAiStreamEvent[] = [];
  let partial = "";
  let version = 0;
  let flushedVersion = 0;
  let inFlight: Promise<void> | null = null;

  const flush = async (
    database: ReportAiProgressDatabase = defaultDatabase,
  ): Promise<void> => {
    if (inFlight !== null) {
      await inFlight;
    }
    if (flushedVersion === version) {
      return;
    }
    const run = (async () => {
      while (flushedVersion < version) {
        const targetVersion = version;
        const partialOutput = partial.length === 0 ? null : partial;
        const trace = JSON.stringify(events);
        await database.scoutInteractiveRun.update({
          where: { id: runId },
          data: {
            partialOutput,
            trace,
          },
        });
        flushedVersion = targetVersion;
      }
    })();
    inFlight = run;
    try {
      await run;
    } finally {
      if (inFlight === run) {
        inFlight = null;
      }
    }
  };

  return {
    record: (rawEvent) => {
      const event = ReportAiStreamEventSchema.parse(rawEvent);
      events.push(event);
      if (event.type === "draft_delta") {
        partial += event.text;
      }
      version++;
      return event;
    },
    flush,
    partialLength: () => partial.length,
    eventCount: () => events.length,
  };
}
