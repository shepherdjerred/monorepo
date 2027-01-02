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

/** Quiet settle window before trusted Markdown decision edits auto-submit. */
const AUTO_SUBMIT_DELAY_MS = 8000;

type SubmitPrompt = { readonly summary?: string | undefined };

type OptimisticState = {
  readonly artifactId: string;
  readonly data: StateObject;
  readonly minRevision: number;
};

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

function nextOptimisticState(options: {
  readonly current: OptimisticState | null;
  readonly artifactId: string;
  readonly serverData: StateObject;
  readonly mode: "replace" | "patch";
  readonly patchData: StateObject;
}): OptimisticState {
  const { current, artifactId, serverData, mode, patchData } = options;
  const base = current?.artifactId === artifactId ? current.data : serverData;
  const nextData =
    mode === "replace" ? patchData : mergeStatePatch(base, patchData);
  return {
    artifactId,
    data: nextData,
    minRevision: current?.minRevision ?? 0,
  };
}

async function flushAndSubmitState(options: {
  readonly targetArtifactId: string;
  readonly targetVersionId: string | undefined;
  readonly summary: string | undefined;
  readonly queue: StateWriteQueue | null;
  readonly currentArtifactId: () => string;
  readonly serverData: () => StateObject;
  readonly defaults: () => StateObject;
  readonly save: (request: {
    readonly artifactId: string;
    readonly versionId: string | undefined;
    readonly mode: "patch";
    readonly data: StateObject;
  }) => Promise<unknown>;
  readonly submit: (input: {
    readonly artifactId: string;
    readonly versionId: string | undefined;
    readonly summary: string | undefined;
  }) => Promise<{ readonly thread: { readonly id: string } }>;
}): Promise<
  | { readonly status: "stale" }
  | { readonly status: "ok"; readonly threadId: string }
> {
  await options.queue?.waitForArtifact(options.targetArtifactId);
  if (options.currentArtifactId() !== options.targetArtifactId) {
    return { status: "stale" };
  }
  const defaults = options.defaults();
  if (
    Object.keys(options.serverData()).length === 0 &&
    Object.keys(defaults).length > 0
  ) {
    await options.save({
      artifactId: options.targetArtifactId,
      versionId: options.targetVersionId,
      mode: "patch",
      data: defaults,
    });
  }
  if (options.currentArtifactId() !== options.targetArtifactId) {
    return { status: "stale" };
  }
  const result = await options.submit({
    artifactId: options.targetArtifactId,
    versionId: options.targetVersionId,
    summary: options.summary,
  });
  return options.currentArtifactId() === options.targetArtifactId
    ? { status: "ok", threadId: result.thread.id }
    : { status: "stale" };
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

  const [prevId, setPrevId] = useState(artifactId);
  const [hasInteractive, setHasInteractive] = useState(false);
  const [trustedAutoSubmit, setTrustedAutoSubmit] = useState(false);
  const [defaults, setDefaults] = useState<StateObject>({});
  const [optimistic, setOptimistic] = useState<OptimisticState | null>(null);
  const [savingArtifactId, setSavingArtifactId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitPrompt, setSubmitPrompt] = useState<SubmitPrompt | null>(null);
  const [autoSubmitDeadline, setAutoSubmitDeadline] = useState<number | null>(
    null,
  );

  if (artifactId !== prevId) {
    setPrevId(artifactId);
    setHasInteractive(false);
    setTrustedAutoSubmit(false);
    setDefaults({});
    setOptimistic(null);
    setError(null);
    setSubmitPrompt(null);
    setAutoSubmitDeadline(null);
  }

  const refs = useRef({
    versionId,
    artifactId,
    serverData: query.data?.data ?? {},
    defaults,
    trusted: trustedAutoSubmit,
    save: saveMutation.mutateAsync,
  });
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
    onError: setError,
    onOptimistic: setOptimistic,
    onScheduleAutoSubmit: setAutoSubmitDeadline,
  });

  const onInteractive = useCallback(
    (registration?: InteractiveRegistration) => {
      setHasInteractive(true);
      if (registration?.trusted === true) setTrustedAutoSubmit(true);
      const nextDefaults = registration?.defaults;
      if (nextDefaults !== undefined && Object.keys(nextDefaults).length > 0) {
        setDefaults((current) => mergeStatePatch(current, nextDefaults));
      }
    },
    [],
  );

  const onPatch = useCallback(
    (
      mode: "replace" | "patch",
      patchData: StateObject,
      ack?: (result: StateSaveAck) => void,
    ) => {
      const targetArtifactId = refs.current.artifactId;
      const targetVersionId = refs.current.versionId;
      setHasInteractive(true);
      setError(null);
      setOptimistic((current) =>
        nextOptimisticState({
          current,
          artifactId: targetArtifactId,
          serverData: refs.current.serverData,
          mode,
          patchData,
        }),
      );
      if (refs.current.trusted) {
        setAutoSubmitDeadline(Date.now() + AUTO_SUBMIT_DELAY_MS);
      }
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
    [],
  );

  const onRequestSubmit = useCallback((summary?: string) => {
    setHasInteractive(true);
    setSubmitPrompt({ summary });
  }, []);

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

  const runSubmit = useCallback(
    async (summary?: string): Promise<void> => {
      const targetArtifactId = refs.current.artifactId;
      setError(null);
      setAutoSubmitDeadline(null);
      try {
        const outcome = await flushAndSubmitState({
          targetArtifactId,
          targetVersionId: refs.current.versionId,
          summary,
          queue: queueRef.current,
          currentArtifactId: () => refs.current.artifactId,
          serverData: () => refs.current.serverData,
          defaults: () => refs.current.defaults,
          save: (request) => refs.current.save(request),
          submit: (input) => submitMutation.mutateAsync(input),
        });
        if (outcome.status === "ok") {
          setSubmitPrompt(null);
          onSubmittedThread(outcome.threadId);
        }
      } catch (error_) {
        if (refs.current.artifactId === targetArtifactId) {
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
