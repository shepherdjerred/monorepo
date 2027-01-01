import { describe, expect, test } from "vitest";
import {
  withCompactionLock,
  withIdleCompactionLock,
} from "./compaction-lock.ts";

/** A writer that holds the lock until `finish` is called. */
function holder(log: string[], name: string) {
  const gate = Promise.withResolvers<boolean>();
  return {
    run: async () => {
      log.push(`${name} starts`);
      await gate.promise;
      log.push(`${name} ends`);
    },
    finish: () => {
      gate.resolve(true);
    },
  };
}

describe("withIdleCompactionLock", () => {
  test("waits for every main build that runs or waits", async () => {
    const log: string[] = [];
    const first = holder(log, "main 1");
    const second = holder(log, "main 2");
    const running = withCompactionLock(first.run);
    const step = withIdleCompactionLock(async () => {
      log.push(await Promise.resolve("step"));
    });
    // Asked for after the step, and still goes first.
    const waiting = withCompactionLock(second.run);

    first.finish();
    await running;
    second.finish();
    await Promise.all([waiting, step]);
    expect(log).toEqual([
      "main 1 starts",
      "main 1 ends",
      "main 2 starts",
      "main 2 ends",
      "step",
    ]);
  });

  test("a main build waits for the step that is running, not the next one", async () => {
    const log: string[] = [];
    const first = holder(log, "step 1");
    const steps = (async () => {
      await withIdleCompactionLock(first.run);
      await withIdleCompactionLock(async () => {
        log.push(await Promise.resolve("step 2"));
      });
    })();
    const main = withCompactionLock(async () => {
      log.push(await Promise.resolve("main"));
    });
    first.finish();
    await Promise.all([steps, main]);
    expect(log).toEqual(["step 1 starts", "step 1 ends", "main", "step 2"]);
  });

  test("stops waiting when it is cancelled, and a failed writer frees the lock", async () => {
    const main = holder([], "main");
    const running = withCompactionLock(async () => {
      await main.run();
      throw new Error("main failed");
    });
    const controller = new AbortController();
    const step = withIdleCompactionLock(
      async () => await Promise.resolve("ran"),
      controller.signal,
    );
    controller.abort(new Error("cancelled"));
    await expect(step).rejects.toThrow("cancelled");

    main.finish();
    await expect(running).rejects.toThrow("main failed");
    expect(
      await withIdleCompactionLock(async () => await Promise.resolve("ran")),
    ).toBe("ran");
  });
});
