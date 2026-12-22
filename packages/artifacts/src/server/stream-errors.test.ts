import { describe, expect, it } from "vitest";
import { watchStream } from "./stream-errors.ts";

describe("watchStream", () => {
  it("forwards chunks and closes cleanly", async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    const watched = watchStream(source, { versionId: "v1", op: "get" });
    const bytes = new Uint8Array(await new Response(watched).arrayBuffer());
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("ignores late resolution after client cancel without throwing Controller is already closed", async () => {
    let resolveRead: ((value: Uint8Array) => void) | undefined;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        return new Promise<void>((resolve) => {
          resolveRead = (chunk) => {
            controller.enqueue(chunk);
            controller.close();
            resolve();
          };
        });
      },
    });
    const watched = watchStream(source, { versionId: "v1", op: "get" });
    const reader = watched.getReader();
    const pendingRead = reader.read();
    await reader.cancel("client disconnected");
    // Resolving the underlying stream after cancel must not throw.
    resolveRead?.(new Uint8Array([9]));
    const result = await pendingRead;
    expect(result.done).toBe(true);
  });
});
