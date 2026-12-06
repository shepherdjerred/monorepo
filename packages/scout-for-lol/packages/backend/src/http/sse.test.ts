import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createSseStream, createSseWriter } from "#src/http/sse.ts";
import { fakeSseController } from "#src/testing/sse-controller.ts";

describe("createSseWriter", () => {
  test("validates events before enqueueing and surfaces schema errors", () => {
    const Schema = z.object({
      type: z.literal("delta"),
      text: z.string().min(1),
    });
    const controller = fakeSseController();
    const writer = createSseWriter<z.infer<typeof Schema>>(
      controller,
      (event) => Schema.parse(event),
    );

    writer.emit({ type: "delta", text: "hello" });
    expect(controller.chunks).toEqual([
      'event: delta\ndata: {"type":"delta","text":"hello"}\n\n',
    ]);
    expect(() => {
      writer.emit({ type: "delta", text: "" });
    }).toThrow();
    expect(writer.isClosed()).toBe(false);
  });

  test("marks writer closed when enqueue throws on a closed controller", () => {
    const controller = fakeSseController();
    const writer = createSseWriter(controller);
    controller.close();

    expect(() => {
      writer.emit({ type: "delta" });
    }).not.toThrow();
    expect(writer.isClosed()).toBe(true);
  });

  test("finish writes optional terminal event, closes once, and ignores later writes", () => {
    const controller = fakeSseController();
    const writer = createSseWriter(controller);

    writer.finish({ type: "done" });
    writer.emit({ type: "late" });
    writer.finish({ type: "done" });

    expect(controller.isClosed()).toBe(true);
    expect(controller.chunks).toEqual([
      'event: done\ndata: {"type":"done"}\n\n',
    ]);
  });

  test("finish without an event closes cleanly without emitting a frame", () => {
    const controller = fakeSseController();
    const writer = createSseWriter(controller);

    writer.finish();
    expect(controller.isClosed()).toBe(true);
    expect(controller.chunks).toEqual([]);
  });
});

describe("createSseStream", () => {
  test("streams SSE events with standard SSE headers plus custom headers", async () => {
    const sse = createSseStream({
      headers: { "Access-Control-Allow-Origin": "https://scout-for-lol.com" },
    });
    sse.writer.emit({ type: "started" });
    sse.writer.finish({ type: "done" });

    const response = sse.response();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(response.headers.get("Cache-Control")).toBe(
      "no-cache, no-transform",
    );
    expect(response.headers.get("Connection")).toBe("keep-alive");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://scout-for-lol.com",
    );
    expect(await response.text()).toBe(
      'event: started\ndata: {"type":"started"}\n\nevent: done\ndata: {"type":"done"}\n\n',
    );
  });

  test("invokes onCancel when the reader cancels the stream", async () => {
    const onCancel = vi.fn();
    const sse = createSseStream({ onCancel });
    const reader = sse.stream.getReader();
    await reader.cancel();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
