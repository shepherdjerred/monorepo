import { describe, expect, it, vi } from "vitest";
import {
  createStateWriteQueue,
  type SaveStateRequest,
} from "./state-write-queue.ts";

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeQueueHarness(count: number) {
  const saves = Array.from({ length: count }, () =>
    deferred<{ revision: number }>(),
  );
  const calls: SaveStateRequest[] = [];
  const events: string[] = [];
  const queue = createStateWriteQueue({
    save: async (request) => {
      calls.push(request);
      events.push(`save-start:${JSON.stringify(request.data)}`);
      const next = saves[calls.length - 1];
      if (next === undefined) throw new Error("unexpected save");
      const result = await next.promise;
      events.push(`save-end:${String(result.revision)}`);
      return result;
    },
    onSavingChange: vi.fn(),
    onSaved: vi.fn(),
    onError: vi.fn(),
    onBatchFinished: vi.fn(),
  });
  return { queue, saves, calls, events };
}

describe("createStateWriteQueue", () => {
  it("stamps artifactId and versionId onto queued writes so switching artifacts never writes cross-artifact", async () => {
    const { queue, saves, calls } = makeQueueHarness(3);

    queue.enqueue({
      artifactId: "artifact-a",
      versionId: "ver-a1",
      mode: "patch",
      data: { first: "a1" },
    });
    queue.enqueue({
      artifactId: "artifact-a",
      versionId: "ver-a1",
      mode: "patch",
      data: { second: "a2" },
    });
    queue.enqueue({
      artifactId: "artifact-b",
      versionId: "ver-b1",
      mode: "patch",
      data: { choice: "b1" },
    });

    expect(calls).toEqual([
      {
        artifactId: "artifact-a",
        versionId: "ver-a1",
        mode: "patch",
        data: { first: "a1" },
      },
    ]);

    saves[0]?.resolve({ revision: 1 });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    expect(calls[1]).toEqual({
      artifactId: "artifact-a",
      versionId: "ver-a1",
      mode: "patch",
      data: { second: "a2" },
    });

    saves[1]?.resolve({ revision: 2 });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(3);
    });
    expect(calls[2]).toEqual({
      artifactId: "artifact-b",
      versionId: "ver-b1",
      mode: "patch",
      data: { choice: "b1" },
    });

    saves[2]?.resolve({ revision: 1 });
    await queue.waitForArtifact("artifact-b");
  });

  it("waitForArtifact awaits both the in-flight save and any queued edits behind it", async () => {
    const { queue, saves, events } = makeQueueHarness(2);

    queue.enqueue({
      artifactId: "artifact-a",
      versionId: "ver-1",
      mode: "patch",
      data: { a: 1 },
    });
    queue.enqueue({
      artifactId: "artifact-a",
      versionId: "ver-1",
      mode: "patch",
      data: { b: 2 },
    });

    let submitted = false;
    const submitPromise = (async () => {
      await queue.waitForArtifact("artifact-a");
      submitted = true;
      events.push("submit");
    })();

    await Promise.resolve();
    expect(submitted).toBe(false);

    saves[0]?.resolve({ revision: 1 });
    await vi.waitFor(() => {
      expect(events).toContain('save-start:{"b":2}');
    });
    expect(submitted).toBe(false);

    saves[1]?.resolve({ revision: 2 });
    await submitPromise;
    expect(events).toEqual([
      'save-start:{"a":1}',
      "save-end:1",
      'save-start:{"b":2}',
      "save-end:2",
      "submit",
    ]);
  });

  it("cancelAndWaitForArtifact drops queued batches and awaits the in-flight save before reset runs", async () => {
    const { queue, saves, events } = makeQueueHarness(1);
    const droppedAck = vi.fn();

    queue.enqueue({
      artifactId: "artifact-a",
      versionId: "ver-1",
      mode: "patch",
      data: { draft: "one" },
    });
    queue.enqueue(
      {
        artifactId: "artifact-a",
        versionId: "ver-1",
        mode: "patch",
        data: { draft: "two" },
      },
      droppedAck,
    );

    let resetRan = false;
    const resetPromise = (async () => {
      await queue.cancelAndWaitForArtifact("artifact-a");
      resetRan = true;
      events.push("reset");
    })();

    expect(droppedAck).toHaveBeenCalledWith({
      ok: false,
      revision: null,
      error: "State reset",
    });
    await Promise.resolve();
    expect(resetRan).toBe(false);

    saves[0]?.resolve({ revision: 1 });
    await resetPromise;

    expect(events).toEqual([
      'save-start:{"draft":"one"}',
      "save-end:1",
      "reset",
    ]);
  });

  it("reports saved artifactId and revision to onSaved for synchronous cache updates", async () => {
    const onSaved = vi.fn();
    const save = deferred<{ revision: number }>();
    const queue = createStateWriteQueue({
      save: () => save.promise,
      onSavingChange: vi.fn(),
      onSaved,
      onError: vi.fn(),
      onBatchFinished: vi.fn(),
    });

    queue.enqueue({
      artifactId: "artifact-z",
      versionId: "ver-9",
      mode: "patch",
      data: { choice: "flush" },
    });

    save.resolve({ revision: 4 });
    await queue.waitForArtifact("artifact-z");
    expect(onSaved).toHaveBeenCalledWith("artifact-z", 4);
  });
});
