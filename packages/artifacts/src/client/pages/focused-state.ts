import { useCallback, useMemo, useRef, useState } from "react";
import { mergeStatePatch, type StateObject } from "#shared/state.ts";
import {
  useResetArtifactState,
  useSaveArtifactState,
  useSubmitArtifactState,
} from "#client/data/mutations.ts";
import { useArtifactState } from "#client/data/queries.ts";
import type { StateSaveAck, ViewerStateBridge } from "#client/viewers/types.ts";

type QueuedWrite = {
  mode: "replace" | "patch";
  data: StateObject;
  acks: ((result: StateSaveAck) => void)[];
};

type SubmitPrompt = {
  readonly summary?: string | undefined;
};

/**
 * Coordinates persisted reviewer state for one focused artifact: hydrates from
 * `state.get`, coalesces rapid edits sequentially so no field is dropped,
 * gates iframe-initiated submissions behind a trusted host confirmation modal,
 * and exposes status/actions for `ArtifactStateBar`.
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitPrompt, setSubmitPrompt] = useState<SubmitPrompt | null>(null);

  if (artifactId !== prevId) {
    setPrevId(artifactId);
    setHasInteractive(false);
    setOptimistic(null);
    setSaving(false);
    setError(null);
    setSubmitPrompt(null);
  }

  const inFlightRef = useRef(false);
  const queueRef = useRef<QueuedWrite | null>(null);
  const versionIdRef = useRef(versionId);
  versionIdRef.current = versionId;
  const artifactIdRef = useRef(artifactId);
  artifactIdRef.current = artifactId;
  const saveRef = useRef(saveMutation.mutateAsync);
  saveRef.current = saveMutation.mutateAsync;

  const drainQueue = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSaving(true);
    try {
      while (queueRef.current !== null) {
        const batch = queueRef.current;
        queueRef.current = null;
        try {
          const saved = await saveRef.current({
            artifactId: artifactIdRef.current,
            mode: batch.mode,
            data: batch.data,
            versionId: versionIdRef.current,
          });
          setError(null);
          for (const ack of batch.acks) {
            ack({ ok: true, revision: saved.revision });
          }
        } catch (error_) {
          const message =
            error_ instanceof Error ? error_.message : "Could not save draft";
          setError(message);
          for (const ack of batch.acks) {
            ack({ ok: false, revision: null, error: message });
          }
        }
      }
    } finally {
      inFlightRef.current = false;
      setSaving(false);
      setOptimistic(null);
    }
  }, []);

  const onInteractive = useCallback(() => {
    setHasInteractive(true);
  }, []);

  const onPatch = useCallback(
    (
      mode: "replace" | "patch",
      patchData: StateObject,
      ack?: (result: StateSaveAck) => void,
    ) => {
      setHasInteractive(true);
      setError(null);
      setOptimistic((current) => {
        const base =
          current?.artifactId === artifactIdRef.current
            ? current.data
            : (query.data?.data ?? {});
        const nextData =
          mode === "replace" ? patchData : mergeStatePatch(base, patchData);
        return { artifactId: artifactIdRef.current, data: nextData };
      });

      const pending = queueRef.current;
      if (pending === null) {
        queueRef.current = {
          mode,
          data: patchData,
          acks: ack === undefined ? [] : [ack],
        };
      } else if (mode === "replace") {
        pending.mode = "replace";
        pending.data = patchData;
        if (ack !== undefined) pending.acks.push(ack);
      } else {
        pending.data = mergeStatePatch(pending.data, patchData);
        if (ack !== undefined) pending.acks.push(ack);
      }
      void drainQueue();
    },
    [drainQueue, query.data?.data],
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
      setError(null);
      await drainQueue();
      try {
        const result = await submitMutation.mutateAsync({
          artifactId: artifactIdRef.current,
          versionId: versionIdRef.current,
          summary,
        });
        setSubmitPrompt(null);
        onSubmittedThread(result.thread.id);
      } catch (error_) {
        setError(
          error_ instanceof Error
            ? error_.message
            : "Could not submit responses",
        );
      }
    },
    [drainQueue, submitMutation, onSubmittedThread],
  );

  const runReset = useCallback(async (): Promise<void> => {
    setError(null);
    queueRef.current = null;
    setOptimistic(null);
    try {
      await resetMutation.mutateAsync({ artifactId: artifactIdRef.current });
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : "Could not reset state",
      );
    }
  }, [resetMutation]);

  return {
    bridge,
    showBar,
    data: effectiveData,
    revision,
    submittedRev,
    hasSavedData,
    saving,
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
