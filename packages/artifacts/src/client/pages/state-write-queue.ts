import { mergeStatePatch, type StateObject } from "#shared/state.ts";
import type { StateSaveAck } from "#client/viewers/types.ts";

export type SaveStateRequest = {
  readonly artifactId: string;
  readonly versionId: string | undefined;
  readonly mode: "replace" | "patch";
  readonly data: StateObject;
};

type QueuedWrite = {
  readonly artifactId: string;
  readonly versionId: string | undefined;
  mode: "replace" | "patch";
  data: StateObject;
  acks: ((result: StateSaveAck) => void)[];
};

export type StateWriteQueue = {
  readonly enqueue: (
    request: SaveStateRequest,
    ack?: (result: StateSaveAck) => void,
  ) => void;
  readonly waitForArtifact: (artifactId: string) => Promise<void>;
  readonly cancelAndWaitForArtifact: (artifactId: string) => Promise<void>;
  readonly hasPendingForArtifact: (artifactId: string) => boolean;
};

/**
 * Serializes draft saves across rapid edits and artifact switches. Each queued
 * batch is stamped with its own `artifactId` and `versionId`, so switching
 * artifacts never writes stale edits onto the newly opened artifact, and
 * `submit` genuinely awaits in-flight saves before mutating the row.
 */
export function createStateWriteQueue(options: {
  readonly save: (
    request: SaveStateRequest,
  ) => Promise<{ readonly revision: number }>;
  readonly onSavingChange: (artifactId: string | null) => void;
  readonly onSaved: (artifactId: string, revision: number) => void;
  readonly onError: (artifactId: string, message: string) => void;
  readonly onBatchFinished: (artifactId: string) => void;
}): StateWriteQueue {
  const queue: QueuedWrite[] = [];
  let drainPromise: Promise<void> | null = null;
  let activeSave: {
    readonly artifactId: string;
    readonly promise: Promise<void>;
  } | null = null;

  async function runBatch(batch: QueuedWrite): Promise<void> {
    options.onSavingChange(batch.artifactId);
    try {
      const saved = await options.save({
        artifactId: batch.artifactId,
        versionId: batch.versionId,
        mode: batch.mode,
        data: batch.data,
      });
      options.onSaved(batch.artifactId, saved.revision);
      for (const ack of batch.acks) {
        ack({ ok: true, revision: saved.revision });
      }
    } catch (error_) {
      const message =
        error_ instanceof Error ? error_.message : "Could not save draft";
      options.onError(batch.artifactId, message);
      for (const ack of batch.acks) {
        ack({ ok: false, revision: null, error: message });
      }
    }
  }

  function drain(): Promise<void> {
    if (drainPromise !== null) return drainPromise;
    const running = (async (): Promise<void> => {
      try {
        while (queue.length > 0) {
          const batch = queue.shift();
          if (batch === undefined) continue;
          const batchPromise = runBatch(batch);
          activeSave = { artifactId: batch.artifactId, promise: batchPromise };
          try {
            await batchPromise;
          } finally {
            activeSave = null;
            options.onBatchFinished(batch.artifactId);
          }
        }
      } finally {
        drainPromise = null;
        options.onSavingChange(null);
      }
    })();
    drainPromise = running;
    return running;
  }

  return {
    enqueue(request, ack) {
      const tail = queue.at(-1);
      if (
        tail !== undefined &&
        tail.artifactId === request.artifactId &&
        tail.versionId === request.versionId
      ) {
        if (request.mode === "replace") {
          tail.mode = "replace";
          tail.data = request.data;
        } else {
          tail.data = mergeStatePatch(tail.data, request.data);
        }
        if (ack !== undefined) tail.acks.push(ack);
      } else {
        queue.push({
          artifactId: request.artifactId,
          versionId: request.versionId,
          mode: request.mode,
          data: request.data,
          acks: ack === undefined ? [] : [ack],
        });
      }
      void drain();
    },

    async waitForArtifact(artifactId) {
      while (
        activeSave?.artifactId === artifactId ||
        queue.some((item) => item.artifactId === artifactId)
      ) {
        await (drainPromise ?? drain());
      }
    },

    async cancelAndWaitForArtifact(artifactId) {
      const kept: QueuedWrite[] = [];
      for (const item of queue) {
        if (item.artifactId === artifactId) {
          for (const ack of item.acks) {
            ack({ ok: false, revision: null, error: "State reset" });
          }
        } else {
          kept.push(item);
        }
      }
      queue.splice(0, queue.length, ...kept);
      if (activeSave?.artifactId === artifactId) {
        await activeSave.promise;
      }
    },

    hasPendingForArtifact(artifactId) {
      return (
        activeSave?.artifactId === artifactId ||
        queue.some((item) => item.artifactId === artifactId)
      );
    },
  };
}
