import type { RecordedRunEvent } from "@shepherdjerred/pr-fleet-controller/src/domain/run-events.ts";
import type { FleetSnapshot } from "@shepherdjerred/pr-fleet-controller/src/domain/schemas.ts";

export type SpanRecord = {
  id: string;
  traceId: string;
  parentSpanId?: string | undefined;
  name: string;
  type: string;
  entityName?: string | undefined;
  startTime?: string | undefined;
  endTime?: string | undefined;
  input?: unknown;
  output?: unknown;
  attributes?: unknown;
  metadata?: Record<string, unknown> | undefined;
  tags?: string[] | undefined;
  errorInfo?: unknown;
  isRootSpan?: boolean | undefined;
};

export type TimelineItem =
  | { kind: "event"; t: number; order: number; event: RecordedRunEvent }
  | { kind: "span"; t: number; order: number; span: SpanRecord };

export type PrView = {
  number: number;
  timeline: TimelineItem[];
  spanIds: Set<string>;
};

export type ProgressUpdate = {
  label: string;
  timestamp: string;
};

export type PrProgress = {
  latest: ProgressUpdate | null;
  blocker:
    | (ProgressUpdate & { failureClass: string; repeatCount: number })
    | null;
  failures: Map<string, number>;
};

export type FleetProgress = {
  setupsCompleted: number;
  publicationsConfirmed: number;
  leaseDenials: number;
  failures: Map<string, number>;
  prs: Map<number, PrProgress>;
};

export type RunStatus = "live" | "completed" | "failed";

export type RunView = {
  fleet: FleetSnapshot | null;
  prs: Map<number, PrView>;
  fleetTimeline: TimelineItem[];
  fleetSpanIds: Set<string>;
  tracePrNumbers: Map<string, number>;
  lastEventSeq: number;
  runStatus: RunStatus;
  progress: FleetProgress;
  failureSignals: Map<string, string>;
  counter: number;
};
