/**
 * REST routes mounted under `/api/security`: the live SSE event stream.
 * Commands and queries go through tRPC.
 */
import type { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import {
  ProjectSlugSchema,
  SECURITY_STREAM_EVENT,
  type SecurityStreamFrame,
} from "#shared/contract.ts";
import type { SecurityEventBus } from "#server/event-bus.ts";

/** Below Bun's default 10 s idle timeout, so idle streams stay open. */
export const DEFAULT_HEARTBEAT_MS = 8000;
/** A subscriber this far behind is cut off; it reconnects and refetches. */
const MAX_PENDING_FRAMES = 1000;

export type SecurityRoutesOptions = {
  readonly bus: SecurityEventBus;
  readonly heartbeatMs: number;
};

type QueuedPollResult =
  | { readonly kind: "frame"; readonly frame: SecurityStreamFrame }
  | { readonly kind: "heartbeat" }
  | { readonly kind: "closed" };

class SecurityStreamBuffer {
  private readonly frames: SecurityStreamFrame[] = [];
  private closed = false;
  private notify: (() => void) | null = null;

  push(frame: SecurityStreamFrame): void {
    if (this.closed) return;
    if (this.frames.length >= MAX_PENDING_FRAMES) {
      this.close();
      return;
    }
    this.frames.push(frame);
    this.flushNotify();
  }

  close(): void {
    this.closed = true;
    this.flushNotify();
  }

  isClosed(): boolean {
    return this.closed;
  }

  async next(heartbeatMs: number): Promise<QueuedPollResult> {
    if (this.isClosed()) return { kind: "closed" };
    const immediate = this.frames.shift();
    if (immediate !== undefined) return { kind: "frame", frame: immediate };

    await new Promise<void>((resolve) => {
      const handle = setTimeout(() => {
        this.notify = null;
        resolve();
      }, heartbeatMs);
      this.notify = () => {
        clearTimeout(handle);
        this.notify = null;
        resolve();
      };
    });

    if (this.isClosed()) return { kind: "closed" };
    const queued = this.frames.shift();
    return queued === undefined
      ? { kind: "heartbeat" }
      : { kind: "frame", frame: queued };
  }

  private flushNotify(): void {
    const callback = this.notify;
    this.notify = null;
    callback?.();
  }
}

async function streamSecurityEvents(
  sse: SSEStreamingApi,
  options: SecurityRoutesOptions,
  projectFilter: string | null,
): Promise<void> {
  const buffer = new SecurityStreamBuffer();
  const stopListening = options.bus.subscribe((frame) => {
    if (projectFilter !== null && frame.projectSlug !== projectFilter) return;
    buffer.push(frame);
  });
  sse.onAbort(() => {
    buffer.close();
  });

  let counter = 0;
  const isAborted = () => sse.aborted;
  try {
    await sse.write("retry: 3000\n: connected\n\n");
    while (!isAborted()) {
      const next = await buffer.next(options.heartbeatMs);
      if (next.kind === "closed" || isAborted()) break;
      if (next.kind === "heartbeat") {
        await sse.write(": heartbeat\n\n");
        continue;
      }
      counter += 1;
      await sse.writeSSE({
        event: SECURITY_STREAM_EVENT,
        id: `${next.frame.projectSlug}:${String(counter)}`,
        data: JSON.stringify(next.frame),
      });
    }
  } finally {
    buffer.close();
    stopListening();
  }
}

export function registerSecurityRoutes(
  app: Hono,
  options: SecurityRoutesOptions,
): void {
  app.get("/events/stream", (context) => {
    const rawProject = context.req.query("project");
    let projectSlug: string | null = null;
    if (rawProject !== undefined && rawProject !== "") {
      const parsed = ProjectSlugSchema.safeParse(rawProject);
      if (!parsed.success) {
        return context.json(
          { error: `"${rawProject}" is not a valid project slug` },
          400,
        );
      }
      projectSlug = parsed.data;
    }
    return streamSSE(context, (sse) =>
      streamSecurityEvents(sse, options, projectSlug),
    );
  });
}
