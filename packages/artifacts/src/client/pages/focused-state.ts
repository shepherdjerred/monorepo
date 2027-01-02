import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mergeStatePatch, type StateObject } from "#shared/state.ts";
import {
  useSaveArtifactState,
  useSubmitArtifactState,
} from "#client/data/mutations.ts";
import { useArtifactState } from "#client/data/queries.ts";
import type {
  InteractiveRegistration,
  StateSaveAck,
  ViewerStateBridge,
} from "#client/viewers/types.ts";
import {
  createStateWriteQueue,
  type SaveStateRequest,
  type StateWriteQueue,
} from "./state-write-queue.ts";
import {
  AUTO_SUBMIT_DELAY_MS,
  nextOptimisticState,
  useArtifactStateSubmit,
  useLocalArtifactState,
  type OptimisticState,
} from "./focused-state-helpers.ts";

function useAutoSubmitCountdown(
  deadline: number | null,
  enabled: boolean,
  onExpire: () => void,
): number | null {
  const [nowTick, setNowTick] = useState(() => Date.now());
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (deadline === null || !enabled) return;
    if (deadline - Date.now() <= 0) {
      onExpireRef.current();
      return;
    }
    const tick = globalThis.setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (deadline - now <= 0) {
        globalThis.clearInterval(tick);
        onExpireRef.current();
      }
    }, 500);
    return () => {
      globalThis.clearInterval(tick);
    };
  }, [deadline, enabled]);

  if (deadline === null || !enabled) return null;
  const effectiveNow = Math.max(nowTick, deadline - AUTO_SUBMIT_DELAY_MS);
  return Math.max(1, Math.ceil((deadline - effectiveNow) / 1000));
}

function useArtifactWriteQueue(options: {
  readonly refs: React.RefObject<{
    readonly artifactId: string;
    readonly trusted: boolean;
    readonly save: (
      request: SaveStateRequest,
    ) => Promise<{ readonly revision: number }>;
  }>;
  readonly onSavingChange: (artifactId: string | null) => void;
  readonly onError: (message: string | null) => void;
  readonly onOptimistic: React.Dispatch<
    React.SetStateAction<OptimisticState | null>
  >;
  readonly onScheduleAutoSubmit: (deadline: number) => void;
}): React.RefObject<StateWriteQueue | null> {
  const queueRef = useRef<StateWriteQueue | null>(null);
  queueRef.current ??= createStateWriteQueue({
    save: (request) => options.refs.current.save(request),
    onSavingChange: options.onSavingChange,
    onSaved: (savedArtifactId, savedRev) => {
      if (options.refs.current.artifactId !== savedArtifactId) return;
      options.onError(null);
      options.onOptimistic((current) =>
        current?.artifactId === savedArtifactId
          ? { ...current, minRevision: Math.max(current.minRevision, savedRev) }
          : current,
      );
      if (options.refs.current.trusted) {
        options.onScheduleAutoSubmit(Date.now() + AUTO_SUBMIT_DELAY_MS);
      }
    },
    onError: (failedArtifactId, message) => {
      if (options.refs.current.artifactId === failedArtifactId) {
        options.onError(message);
      }
    },
    onBatchFinished: (finishedArtifactId) => {
      if (
        queueRef.current?.hasPendingForArtifact(finishedArtifactId) === true
      ) {
        return;
      }
      options.onOptimistic((current) =>
        current?.artifactId === finishedArtifactId ? null : current,
      );
    },
  });
  return queueRef;
}

/**
 * Coordinates persisted reviewer state for one focused artifact: hydrates from
 * `state.get`, coalesces rapid edits sequentially per artifact without cache
 * flicker, auto-submits trusted Markdown decision blocks after a quiet settle
 * window (merging declared defaults), and gates iframe-initiated submissions
 * behind a trusted host confirmation modal.
 */
export function useFocusedArtifactState(options: {
  readonly artifactId: string;
  readonly versionId: string | undefined;
  readonly onSubmittedThread: (threadId: string) => void;
}) {
  const { artifactId, versionId, onSubmittedThread } = options;
  const query = useArtifactState(artifactId);
  const saveMutation = useSaveArtifactState();
  const submitMutation = useSubmitArtifactState();
  const [savingArtifactId, setSavingArtifactId] = useState<string | null>(null);

  const initialDefaults: StateObject = {};
  const refs = useRef({
    versionId,
    artifactId,
    serverData: query.data?.data ?? {},
    defaults: initialDefaults,
    trusted: false,
    save: saveMutation.mutateAsync,
  });

  const local = useLocalArtifactState(artifactId, refs);
  const { current, updateCurrentArtifact } = local;
  const {
    hasInteractive,
    trustedAutoSubmit,
    defaults,
    optimistic,
    error,
    submitPrompt,
    autoSubmitDeadline,
  } = current;

  refs.current = {
    versionId,
    artifactId,
    serverData: query.data?.data ?? {},
    defaults,
    trusted: trustedAutoSubmit,
    save: saveMutation.mutateAsync,
  };

  const queueRef = useArtifactWriteQueue({
    refs,
    onSavingChange: setSavingArtifactId,
    onError: local.setError,
    onOptimistic: local.setOptimistic,
    onScheduleAutoSubmit: local.setAutoSubmitDeadline,
  });

  const onInteractive = useCallback(
    (registration?: InteractiveRegistration) => {
      updateCurrentArtifact((state) => {
        const nextDefaults = registration?.defaults;
        return {
          ...state,
          hasInteractive: true,
          trustedAutoSubmit:
            registration?.trusted === true ? true : state.trustedAutoSubmit,
          defaults:
            nextDefaults !== undefined && Object.keys(nextDefaults).length > 0
              ? mergeStatePatch(state.defaults, nextDefaults)
              : state.defaults,
        };
      });
    },
    [updateCurrentArtifact],
  );

  const onPatch = useCallback(
    (
      mode: "replace" | "patch",
      patchData: StateObject,
      ack?: (result: StateSaveAck) => void,
    ) => {
      const targetArtifactId = refs.current.artifactId;
      const targetVersionId = refs.current.versionId;
      updateCurrentArtifact((state) => ({
        ...state,
        hasInteractive: true,
        error: null,
        optimistic: nextOptimisticState({
          current: state.optimistic,
          artifactId: targetArtifactId,
          serverData: refs.current.serverData,
          mode,
          patchData,
        }),
        autoSubmitDeadline: refs.current.trusted
          ? Date.now() + AUTO_SUBMIT_DELAY_MS
          : state.autoSubmitDeadline,
      }));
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
    [updateCurrentArtifact],
  );

  const onRequestSubmit = useCallback(
    (summary?: string) => {
      updateCurrentArtifact((state) => ({
        ...state,
        hasInteractive: true,
        submitPrompt: { summary },
      }));
    },
    [updateCurrentArtifact],
  );

  const serverState = query.data ?? null;
  const effectiveData = useMemo<StateObject>(() => {
    const base =
      optimistic?.artifactId === artifactId
        ? optimistic.data
        : (serverState?.data ?? {});
    return Object.keys(defaults).length > 0
      ? mergeStatePatch(defaults, base)
      : base;
  }, [optimistic, artifactId, serverState, defaults]);

  const revision = serverState?.revision ?? 0;
  const submittedRev = serverState?.submittedRev ?? null;
  const hasSavedData =
    serverState !== null ||
    Object.keys(effectiveData).length > 0 ||
    Object.keys(defaults).length > 0;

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

  const { setError, setAutoSubmitDeadline, setSubmitPrompt } = local;
  const runSubmit = useArtifactStateSubmit({
    refs,
    queueRef,
    submit: submitMutation.mutateAsync,
    onSubmittedThread,
    setError,
    setAutoSubmitDeadline,
    setSubmitPrompt,
  });

  const autoSubmitSecondsLeft = useAutoSubmitCountdown(
    autoSubmitDeadline,
    trustedAutoSubmit,
    () => {
      void runSubmit();
    },
  );

  return {
    bridge,
    showBar: hasInteractive || serverState !== null,
    trustedAutoSubmit,
    autoSubmitSecondsLeft,
    data: effectiveData,
    revision,
    submittedRev,
    hasSavedData,
    saving: savingArtifactId === artifactId,
    submitting: submitMutation.isPending,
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
  };
}
