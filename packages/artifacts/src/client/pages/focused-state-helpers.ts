import { useCallback, useState } from "react";
import { mergeStatePatch, type StateObject } from "#shared/state.ts";
import type { SaveStateRequest, StateWriteQueue } from "./state-write-queue.ts";

/** Quiet settle window before trusted Markdown decision edits auto-submit. */
export const AUTO_SUBMIT_DELAY_MS = 8000;

type SubmitPrompt = { readonly summary?: string | undefined };

export type OptimisticState = {
  readonly artifactId: string;
  readonly data: StateObject;
  readonly minRevision: number;
};

type ArtifactLocalState = {
  readonly artifactId: string;
  readonly hasInteractive: boolean;
  readonly trustedAutoSubmit: boolean;
  readonly defaults: StateObject;
  readonly optimistic: OptimisticState | null;
  readonly error: string | null;
  readonly submitPrompt: SubmitPrompt | null;
  readonly autoSubmitDeadline: number | null;
};

function emptyArtifactLocalState(artifactId: string): ArtifactLocalState {
  return {
    artifactId,
    hasInteractive: false,
    trustedAutoSubmit: false,
    defaults: {},
    optimistic: null,
    error: null,
    submitPrompt: null,
    autoSubmitDeadline: null,
  };
}

export function useLocalArtifactState(
  artifactId: string,
  refs: React.RefObject<{ readonly artifactId: string }>,
) {
  const [localState, setLocalState] = useState<ArtifactLocalState>(() =>
    emptyArtifactLocalState(artifactId),
  );
  const current =
    localState.artifactId === artifactId
      ? localState
      : emptyArtifactLocalState(artifactId);

  const updateCurrentArtifact = useCallback(
    (updater: (state: ArtifactLocalState) => ArtifactLocalState) => {
      const targetId = refs.current.artifactId;
      setLocalState((previous) => {
        const base =
          previous.artifactId === targetId
            ? previous
            : emptyArtifactLocalState(targetId);
        return updater(base);
      });
    },
    [refs],
  );

  const setError = useCallback(
    (message: string | null) => {
      updateCurrentArtifact((state) => ({ ...state, error: message }));
    },
    [updateCurrentArtifact],
  );
  const setOptimistic = useCallback<
    React.Dispatch<React.SetStateAction<OptimisticState | null>>
  >(
    (action) => {
      updateCurrentArtifact((state) => ({
        ...state,
        optimistic:
          typeof action === "function" ? action(state.optimistic) : action,
      }));
    },
    [updateCurrentArtifact],
  );
  const setAutoSubmitDeadline = useCallback(
    (deadline: number | null) => {
      updateCurrentArtifact((state) => ({
        ...state,
        autoSubmitDeadline: deadline,
      }));
    },
    [updateCurrentArtifact],
  );
  const setSubmitPrompt = useCallback(
    (prompt: SubmitPrompt | null) => {
      updateCurrentArtifact((state) => ({ ...state, submitPrompt: prompt }));
    },
    [updateCurrentArtifact],
  );

  return {
    current,
    updateCurrentArtifact,
    setError,
    setOptimistic,
    setAutoSubmitDeadline,
    setSubmitPrompt,
  };
}

export function nextOptimisticState(options: {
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

export function useArtifactStateSubmit(options: {
  readonly refs: React.RefObject<{
    readonly artifactId: string;
    readonly versionId: string | undefined;
    readonly serverData: StateObject;
    readonly defaults: StateObject;
    readonly save: (
      request: SaveStateRequest,
    ) => Promise<{ readonly revision: number }>;
  }>;
  readonly queueRef: React.RefObject<StateWriteQueue | null>;
  readonly submit: (input: {
    readonly artifactId: string;
    readonly versionId: string | undefined;
    readonly summary: string | undefined;
  }) => Promise<{ readonly thread: { readonly id: string } }>;
  readonly onSubmittedThread: (threadId: string) => void;
  readonly setError: (message: string | null) => void;
  readonly setAutoSubmitDeadline: (deadline: number | null) => void;
  readonly setSubmitPrompt: (prompt: SubmitPrompt | null) => void;
}) {
  const {
    refs,
    queueRef,
    submit,
    onSubmittedThread,
    setError,
    setAutoSubmitDeadline,
    setSubmitPrompt,
  } = options;
  return useCallback(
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
          submit,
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
    [
      refs,
      queueRef,
      submit,
      onSubmittedThread,
      setError,
      setAutoSubmitDeadline,
      setSubmitPrompt,
    ],
  );
}
