import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { describe, expect, it, vi } from "vitest";
import { createEventBus, streamEventBusSSE } from "./event-bus.ts";

type DemoFrame = {
  readonly topic: string;
  readonly value: number;
};

async function readUntil(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  done: (text: string) => boolean,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 2000;
  while (!done(text)) {
    if (Date.now() > deadline) {
      throw new Error(`stream timed out with: ${text}`);
    }
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

describe("createEventBus", () => {
  it("broadcasts published frames to all active subscribers", () => {
    const bus = createEventBus<DemoFrame>();
    const first: DemoFrame[] = [];
    const second: DemoFrame[] = [];

    expect(bus.subscriberCount()).toBe(0);
    const stopFirst = bus.subscribe((frame) => first.push(frame));
    const stopSecond = bus.subscribe((frame) => second.push(frame));
    expect(bus.subscriberCount()).toBe(2);

    bus.publish({ topic: "alpha", value: 1 });
    expect(first).toEqual([{ topic: "alpha", value: 1 }]);
    expect(second).toEqual([{ topic: "alpha", value: 1 }]);

    stopFirst();
    expect(bus.subscriberCount()).toBe(1);
    bus.publish({ topic: "beta", value: 2 });
    expect(first).toEqual([{ topic: "alpha", value: 1 }]);
    expect(second).toEqual([
      { topic: "alpha", value: 1 },
      { topic: "beta", value: 2 },
    ]);

    stopSecond();
    expect(bus.subscriberCount()).toBe(0);
  });

  it("treats repeated unsubscribe calls as idempotent no-ops", () => {
    const bus = createEventBus<DemoFrame>();
    const stop = bus.subscribe(() => {
      // no-op
    });
    expect(bus.subscriberCount()).toBe(1);
    stop();
    stop();
    stop();
    expect(bus.subscriberCount()).toBe(0);
  });

  it("isolates throwing listeners and logs structured errors by default", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // suppress expected error log in test
    });
    try {
      const bus = createEventBus<DemoFrame>({
        errorEventName: "demo_stream_listener_failed",
      });
      const received: number[] = [];

      bus.subscribe(() => {
        throw new Error("boom");
      });
      bus.subscribe((frame) => {
        received.push(frame.value);
      });

      bus.publish({ topic: "alpha", value: 42 });
      expect(received).toEqual([42]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errorSpy.mock.calls[0]?.[0]))).toEqual({
        level: "error",
        message: "demo_stream_listener_failed",
        error: "boom",
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("supports a custom onListenerError callback and clear()", () => {
    const errors: unknown[] = [];
    const bus = createEventBus<DemoFrame>({
      onListenerError: (error) => errors.push(error),
    });
    const received: number[] = [];

    bus.subscribe(() => {
      throw new Error("listener-1");
    });
    bus.subscribe((frame) => {
      received.push(frame.value);
    });

    bus.publish({ topic: "a", value: 1 });
    expect(errors).toHaveLength(1);
    expect(received).toEqual([1]);

    bus.clear();
    expect(bus.subscriberCount()).toBe(0);
    bus.publish({ topic: "a", value: 2 });
    expect(received).toEqual([1]);
  });
});

function createStreamApp(
  options: Omit<
    Parameters<typeof streamEventBusSSE<DemoFrame>>[1],
    "format"
  > & {
    readonly format?: Parameters<
      typeof streamEventBusSSE<DemoFrame>
    >[1]["format"];
  },
) {
  const app = new Hono();
  app.get("/stream", (c) =>
    streamSSE(c, (stream) =>
      streamEventBusSSE(stream, {
        ...options,
        format:
          options.format ??
          ((frame) => ({
            event: "demo",
            data: JSON.stringify(frame),
          })),
      }),
    ),
  );
  return app;
}

describe("streamEventBusSSE", () => {
  it("streams filtered frames, heartbeats, and unsubscribes cleanly on abort", async () => {
    const bus = createEventBus<DemoFrame>();
    const abortController = new AbortController();
    const app = createStreamApp({
      bus,
      heartbeatMs: 25,
      signal: abortController.signal,
      filter: (frame) => frame.topic === "wanted",
      format: (frame, seq) => ({
        event: "demo",
        id: `${frame.topic}:${String(seq)}`,
        data: JSON.stringify(frame),
      }),
    });

    const response = await app.request("/stream");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();

    const preamble = await readUntil(reader, (text) =>
      text.includes(": connected"),
    );
    expect(preamble).toContain("retry: 3000");
    expect(bus.subscriberCount()).toBe(1);

    bus.publish({ topic: "ignored", value: 1 });
    bus.publish({ topic: "wanted", value: 2 });

    const body = await readUntil(
      reader,
      (text) => text.includes("event: demo") && text.includes(": heartbeat"),
    );
    expect(body).toContain("id: wanted:1");
    expect(body).toContain('data: {"topic":"wanted","value":2}');
    expect(body).not.toContain("ignored");

    abortController.abort();
    await readUntil(reader, () => false);
    expect(bus.subscriberCount()).toBe(0);
  });

  it("closes the stream when onHeartbeat returns false", async () => {
    const bus = createEventBus<DemoFrame>();
    let enabled = true;
    const app = createStreamApp({
      bus,
      heartbeatMs: 15,
      onHeartbeat: () => enabled,
    });

    const response = await app.request("/stream");
    const reader = response.body!.getReader();
    await readUntil(reader, (text) => text.includes(": connected"));
    expect(bus.subscriberCount()).toBe(1);

    enabled = false;
    const end = await readUntil(reader, () => false);
    expect(end).not.toContain(": heartbeat");
    expect(bus.subscriberCount()).toBe(0);
  });

  it("cuts off slow consumers that exceed maxQueued", async () => {
    const bus = createEventBus<DemoFrame>();
    const app = createStreamApp({
      bus,
      heartbeatMs: 50,
      maxQueued: 2,
    });

    const response = await app.request("/stream");
    const reader = response.body!.getReader();
    await readUntil(reader, (text) => text.includes(": connected"));

    // Push more than maxQueued synchronously before the pump drains.
    bus.publish({ topic: "a", value: 1 });
    bus.publish({ topic: "a", value: 2 });
    bus.publish({ topic: "a", value: 3 });

    // Stream terminates cleanly and unsubscribes.
    await readUntil(reader, () => false);
    expect(bus.subscriberCount()).toBe(0);
  });
});
