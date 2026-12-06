const encoder = new TextEncoder();

const SSE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

type SseEvent = {
  readonly type: string;
};

export type SseController = Pick<
  ReadableStreamDefaultController<Uint8Array>,
  "enqueue" | "close"
>;

type SseWriter<Event extends SseEvent> = {
  readonly isClosed: () => boolean;
  readonly emit: (event: Event) => void;
  readonly disconnected: () => void;
  readonly finish: (event?: Event) => void;
};

function formatSseEvent(event: SseEvent): Uint8Array {
  return encoder.encode(
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
  );
}

/**
 * A guarded SSE writer that tolerates a client disappearing mid-stream.
 *
 * Validation runs before touching the stream so schema bugs still surface
 * loudly; only stream enqueue/close errors are treated as a closed client.
 */
export function createSseWriter<Event extends SseEvent>(
  controller: SseController,
  parse?: (event: Event) => Event,
): SseWriter<Event> {
  let closed = false;
  const write = (event: Event): boolean => {
    const validated = parse === undefined ? event : parse(event);
    try {
      controller.enqueue(formatSseEvent(validated));
      return true;
    } catch {
      closed = true;
      return false;
    }
  };

  return {
    isClosed: () => closed,
    emit: (event) => {
      if (closed) return;
      write(event);
    },
    disconnected: () => {
      closed = true;
    },
    finish: (event) => {
      if (closed) return;
      if (event !== undefined && !write(event)) return;
      closed = true;
      try {
        controller.close();
      } catch {
        // The client already closed the stream before finish ran.
      }
    },
  };
}

function createSseResponse(
  stream: ReadableStream<Uint8Array>,
  headers?: Record<string, string>,
): Response {
  return new Response(stream, {
    status: 200,
    headers: {
      ...SSE_HEADERS,
      ...headers,
    },
  });
}

export function createSseStream<Event extends SseEvent>(
  options: {
    headers?: Record<string, string>;
    parse?: (event: Event) => Event;
    onCancel?: () => void;
  } = {},
): {
  stream: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
  writer: SseWriter<Event>;
  response: () => Response;
} {
  let controllerReference:
    | ReadableStreamDefaultController<Uint8Array>
    | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerReference = controller;
    },
    cancel() {
      options.onCancel?.();
    },
  });
  if (controllerReference === undefined) {
    throw new Error("SSE stream did not initialize.");
  }
  const controller = controllerReference;
  const writer = createSseWriter(controller, options.parse);
  return {
    stream,
    controller,
    writer,
    response: () => createSseResponse(stream, options.headers),
  };
}
