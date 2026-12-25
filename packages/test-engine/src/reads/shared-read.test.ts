import { describe, expect, test } from "vitest";
import { ReadAbandonedError, SharedRead } from "./shared-read.ts";

/** A read that ends only when the test says so, recording how it was used. */
function controlledRead() {
  const signals: AbortSignal[] = [];
  const pending: PromiseWithResolvers<string>[] = [];
  const load = (signal: AbortSignal) => {
    const next = Promise.withResolvers<string>();
    signals.push(signal);
    pending.push(next);
    return next.promise;
  };
  return { load, signals, pending };
}

describe("SharedRead", () => {
  test("gives concurrent callers of one key the same read", async () => {
    const reads = new SharedRead<string>();
    const { load, pending } = controlledRead();
    const first = reads.run("14", undefined, load);
    const second = reads.run("14", new AbortController().signal, load);
    const other = reads.run("30", undefined, load);
    expect(pending).toHaveLength(2);

    pending[0]?.resolve("fourteen");
    pending[1]?.resolve("thirty");
    expect(await Promise.all([first, second, other])).toEqual([
      "fourteen",
      "fourteen",
      "thirty",
    ]);

    // Finished reads are not cached.
    const later = reads.run("14", undefined, load);
    expect(pending).toHaveLength(3);
    pending[2]?.resolve("again");
    expect(await later).toBe("again");
  });

  test("aborts the read only when its last caller leaves", async () => {
    const reads = new SharedRead<string>();
    const { load, signals, pending } = controlledRead();
    const leaver = new AbortController();
    const stayer = new AbortController();
    const left = reads.run("14", leaver.signal, load);
    const stayed = reads.run("14", stayer.signal, load);

    leaver.abort();
    await expect(left).rejects.toBeInstanceOf(ReadAbandonedError);
    expect(signals[0]?.aborted).toBe(false);

    stayer.abort();
    await expect(stayed).rejects.toBeInstanceOf(ReadAbandonedError);
    expect(signals[0]?.aborted).toBe(true);

    // A new caller starts over instead of joining the aborted read.
    const fresh = reads.run("14", undefined, load);
    expect(pending).toHaveLength(2);
    pending[0]?.reject(new Error("canceled"));
    pending[1]?.resolve("fresh");
    expect(await fresh).toBe("fresh");
  });

  test("passes a failure to every caller and then forgets it", async () => {
    const reads = new SharedRead<string>();
    const { load, pending } = controlledRead();
    const first = reads.run("14", undefined, load);
    const second = reads.run("14", undefined, load);
    pending[0]?.reject(new Error("database down"));
    await expect(first).rejects.toThrow("database down");
    await expect(second).rejects.toThrow("database down");

    const retry = reads.run("14", undefined, load);
    pending[1]?.resolve("recovered");
    expect(await retry).toBe("recovered");
  });

  test("does not start a read for a caller that has already left", async () => {
    const { load, pending } = controlledRead();
    await expect(
      new SharedRead<string>().run("14", AbortSignal.abort(), load),
    ).rejects.toBeInstanceOf(ReadAbandonedError);
    expect(pending).toHaveLength(0);
  });
});
