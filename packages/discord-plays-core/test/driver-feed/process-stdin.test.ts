import { describe, expect, it } from "vitest";
import {
  createFileSinkWritable,
  type DriverFeedProcess,
} from "#src/driver-feed/process-stdin.ts";
import { LatestFrameSink } from "#src/stream/latest-frame-sink.ts";

function noop(): void {
  return;
}

function toBytes(
  chunk: Parameters<DriverFeedProcess["stdin"]["write"]>[0],
): Uint8Array {
  if (chunk instanceof Uint8Array) {
    return new Uint8Array(chunk);
  }
  if (typeof chunk === "string") {
    return new Uint8Array(Buffer.from(chunk));
  }
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return new Uint8Array(chunk);
}

function nextTick(): Promise<boolean> {
  return new Promise((resolve) => {
    process.nextTick(() => {
      resolve(true);
    });
  });
}

describe("createFileSinkWritable", () => {
  it("propagates backpressure to LatestFrameSink until pending writes flush", async () => {
    const firstWriteStarted = Promise.withResolvers<boolean>();
    const firstWriteGate = Promise.withResolvers<number>();
    const flushStarted = Promise.withResolvers<boolean>();
    const flushGate = Promise.withResolvers<number>();
    const written: Uint8Array[] = [];
    let endCalls = 0;

    const fakeStdin: DriverFeedProcess["stdin"] = {
      write(chunk) {
        const bytes = toBytes(chunk);
        written.push(bytes);
        if (written.length === 1) {
          firstWriteStarted.resolve(true);
          return firstWriteGate.promise;
        }
        return bytes.byteLength;
      },
      flush() {
        if (written.length === 1) {
          flushStarted.resolve(true);
          return flushGate.promise;
        }
        return 0;
      },
      end() {
        endCalls += 1;
        return 0;
      },
      start: noop,
      ref: noop,
      unref: noop,
    };

    const errors: Error[] = [];
    const writable = createFileSinkWritable(fakeStdin, (error) => {
      errors.push(error);
    });

    const evicted: (number | undefined)[] = [];
    const delivered: (number | undefined)[] = [];
    const frameBytes = 32 * 1024;
    const sink = new LatestFrameSink<number>({
      frameBytes,
      maxBufferedFrames: 2,
      onFrameEvicted: (id) => {
        evicted.push(id);
      },
      onFrameDelivered: (id) => {
        delivered.push(id);
      },
    });
    sink.pipe(writable);

    // Frame 1 enters writable._write and blocks on firstWriteGate + flushGate.
    // Subsequent frames fill the stream boundary and LatestFrameSink's window,
    // after which Frame 5 must evict the oldest queued frame rather than
    // draining unboundedly into FileSink.
    sink.writeFrame(Buffer.alloc(frameBytes, 1), 1);
    await firstWriteStarted.promise;
    for (let id = 2; id <= 5; id += 1) {
      sink.writeFrame(Buffer.alloc(frameBytes, id), id);
      await nextTick();
    }

    expect(written).toHaveLength(1);
    expect(evicted).toEqual([4]);

    // Still blocked until flush() also resolves.
    firstWriteGate.resolve(frameBytes);
    await flushStarted.promise;
    await nextTick();
    expect(written).toHaveLength(1);

    // Once flush completes, buffered frames drain and end() runs on stream finish.
    const finished = Promise.withResolvers<boolean>();
    writable.once("finish", () => {
      finished.resolve(true);
    });
    flushGate.resolve(0);
    sink.end();
    await finished.promise;

    expect(errors).toEqual([]);
    expect(delivered).toEqual([1, 2, 3, 5]);
    expect(written).toHaveLength(4);
    expect(endCalls).toBe(1);
  });

  it("forwards async write rejections to onError", async () => {
    const fakeStdin: DriverFeedProcess["stdin"] = {
      write() {
        return Promise.reject(new Error("EPIPE"));
      },
      flush() {
        return 0;
      },
      end() {
        return 0;
      },
      start: noop,
      ref: noop,
      unref: noop,
    };

    const errorSeen = Promise.withResolvers<Error>();
    const writable = createFileSinkWritable(fakeStdin, (error) => {
      errorSeen.resolve(error);
    });

    writable.write(Buffer.from([1, 2, 3]));
    const err = await errorSeen.promise;
    expect(err.message).toBe("EPIPE");
  });
});
