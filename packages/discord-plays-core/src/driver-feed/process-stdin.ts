import { Writable } from "node:stream";

export type DriverFeedProcess = Bun.Subprocess<"pipe", "pipe", "pipe">;

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export function createFileSinkWritable(
  stdin: DriverFeedProcess["stdin"],
  onError: (error: Error) => void,
): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      void (async () => {
        try {
          await stdin.write(
            chunk instanceof Uint8Array ? chunk : Buffer.from(chunk),
          );
          await stdin.flush();
          callback();
        } catch (error) {
          callback(toError(error));
        }
      })();
    },
    final(callback) {
      void (async () => {
        try {
          await stdin.end();
          callback();
        } catch (error) {
          callback(toError(error));
        }
      })();
    },
  }).on("error", onError);
}
