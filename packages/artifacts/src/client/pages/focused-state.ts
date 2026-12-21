import { useCallback, useMemo, useRef, useState } from "react";
import { mergeStatePatch, type StateObject } from "#shared/state.ts";
import {
  useResetArtifactState,
  useSaveArtifactState,
  useSubmitArtifactState,
} from "#client/data/mutations.ts";
import { useArtifactState } from "#client/data/queries.ts";
import type { StateSaveAck, ViewerStateBridge } from "#client/viewers/types.ts";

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

type SubmitPrompt = {
  readonly summary?: string | undefined;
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
 * `submit` / `reset` genuinely await in-flight saves before mutating the row.
 */
export function createStateWriteQueue(options: {
  readonly save: (
    request: SaveStateRequest,
  ) => Promise<{ readonly revision: number }>;
  readonly onSavingChange: (artifactId: string | null) => void;
  readonly onSaved: (artifactId: string) => void;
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
      options.onSaved(batch.artifactId);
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

/**
 * Coordinates persisted reviewer state for one focused artifact: hydrates from
 * `state.get`, coalesces rapid edits sequentially per artifact, gates
 * iframe-initiated submissions behind a trusted host confirmation modal, and
 * exposes status/actions for `ArtifactStateBar`.
 */
export function useFocusedArtifactState(options: {
  readonly artifactId: string;
  readonly versionId: string | undefined;
  readonly onSubmittedThread: (threadId: string) => void;
}) {
  const { artifactId, versionId, onSubmittedThread } = options;
  const query = useArtifactState(artifactId);
  const saveMutation = useSaveArtifactState();
  const resetMutation = useResetArtifactState();
  const submitMutation = useSubmitArtifactState();

  const [prevId, setPrevId] = useState(artifactId);
  const [hasInteractive, setHasInteractive] = useState(false);
  const [optimistic, setOptimistic] = useState<{
    readonly artifactId: string;
    readonly data: StateObject;
  } | null>(null);
  const [savingArtifactId, setSavingArtifactId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitPrompt, setSubmitPrompt] = useState<SubmitPrompt | null>(null);

  if (artifactId !== prevId) {
    setPrevId(artifactId);
    setHasInteractive(false);
    setOptimistic(null);
    setError(null);
    setSubmitPrompt(null);
  }

  const versionIdRef = useRef(versionId);
  versionIdRef.current = versionId;
  const artifactIdRef = useRef(artifactId);
  artifactIdRef.current = artifactId;
  const saveRef = useRef(saveMutation.mutateAsync);
  saveRef.current = saveMutation.mutateAsync;

  const queueRef = useRef<StateWriteQueue | null>(null);
  queueRef.current ??= createStateWriteQueue({
    save: (request) => saveRef.current(request),
    onSavingChange: setSavingArtifactId,
    onSaved: (savedArtifactId) => {
      if (artifactIdRef.current === savedArtifactId) setError(null);
    },
    onError: (failedArtifactId, message) => {
      if (artifactIdRef.current === failedArtifactId) setError(message);
    },
    onBatchFinished: (finishedArtifactId) => {
      const queue = queueRef.current;
      if (queue?.hasPendingForArtifact(finishedArtifactId) === true) return;
      setOptimistic((current) =>
        current?.artifactId === finishedArtifactId ? null : current,
      );
    },
  });

  const onInteractive = useCallback(() => {
    setHasInteractive(true);
  }, []);

  const onPatch = useCallback(
    (
      mode: "replace" | "patch",
      patchData: StateObject,
      ack?: (result: StateSaveAck) => void,
    ) => {
      const targetArtifactId = artifactIdRef.current;
      const targetVersionId = versionIdRef.current;
      setHasInteractive(true);
      setError(null);
      setOptimistic((current) => {
        const base =
          current?.artifactId === targetArtifactId
            ? current.data
            : (query.data?.data ?? {});
        const nextData =
          mode === "replace" ? patchData : mergeStatePatch(base, patchData);
        return { artifactId: targetArtifactId, data: nextData };
      });
      queueRef.current?.enqueue(
        {
          artifactId: targetArtifactId,
          versionId: targetVersionId,
          mode,
          data: patchData,
        },
        ack,
      );
    },
    [query.data?.data],
  );

  const onRequestSubmit = useCallback((summary?: string) => {
    setHasInteractive(true);
    setSubmitPrompt({ summary });
  }, []);

  const serverState = query.data ?? null;
  const effectiveData = useMemo<StateObject>(() => {
    if (optimistic?.artifactId === artifactId) return optimistic.data;
    return serverState?.data ?? {};
  }, [optimistic, artifactId, serverState]);

  const revision = serverState?.revision ?? 0;
  const submittedRev = serverState?.submittedRev ?? null;
  const hasSavedData =
    serverState !== null || Object.keys(effectiveData).length > 0;
  const showBar = hasInteractive || serverState !== null;

  const bridge = useMemo<ViewerStateBridge>(
    () => ({
      data: effectiveData,
      revision,
      submittedRev,
      onInteractive,
      onPatch,
      onRequestSubmit,
    }),
    [
      effectiveData,
      revision,
      submittedRev,
      onInteractive,
      onPatch,
      onRequestSubmit,
    ],
  );

  const runSubmit = useCallback(
    async (summary?: string): Promise<void> => {
      const targetArtifactId = artifactIdRef.current;
      const targetVersionId = versionIdRef.current;
      setError(null);
      await queueRef.current?.waitForArtifact(targetArtifactId);
      if (artifactIdRef.current !== targetArtifactId) return;
      try {
        const result = await submitMutation.mutateAsync({
          artifactId: targetArtifactId,
          versionId: targetVersionId,
          summary,
        });
        if (artifactIdRef.current === targetArtifactId) {
          setSubmitPrompt(null);
          onSubmittedThread(result.thread.id);
        }
      } catch (error_) {
        if (artifactIdRef.current === targetArtifactId) {
          setError(
            error_ instanceof Error
              ? error_.message
              : "Could not submit responses",
          );
        }
      }
    },
    [submitMutation, onSubmittedThread],
  );

  const runReset = useCallback(async (): Promise<void> => {
    const targetArtifactId = artifactIdRef.current;
    setError(null);
    setOptimistic((current) =>
      current?.artifactId === targetArtifactId ? null : current,
    );
    await queueRef.current?.cancelAndWaitForArtifact(targetArtifactId);
    try {
      await resetMutation.mutateAsync({ artifactId: targetArtifactId });
    } catch (error_) {
      if (artifactIdRef.current === targetArtifactId) {
        setError(
          error_ instanceof Error ? error_.message : "Could not reset state",
        );
      }
    }
  }, [resetMutation]);

  return {
    bridge,
    showBar,
    data: effectiveData,
    revision,
    submittedRev,
    hasSavedData,
    saving: savingArtifactId === artifactId,
    submitting: submitMutation.isPending,
    resetting: resetMutation.isPending,
    error,
    submitPrompt,
    closeSubmitPrompt: () => {
      setSubmitPrompt(null);
    },
    confirmSubmit: () => {
      void runSubmit(submitPrompt?.summary);
    },
    directSubmit: () => {
      void runSubmit();
    },
    reset: () => {
      void runReset();
    },
  };
}
