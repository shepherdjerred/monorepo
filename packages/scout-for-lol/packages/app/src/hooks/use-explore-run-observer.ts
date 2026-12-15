import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import * as Sentry from "@sentry/react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ExploreRunOutcomeResultSchema,
  type ExploreActiveRun,
  type ExploreRunOutcome,
} from "@scout-for-lol/data";
import { applyStreamEvent } from "#src/lib/explore/explore-turn-state.ts";
import { observeExploreRun } from "#src/lib/explore/explore-stream.ts";
import {
  setExploreClientRun,
  type ExploreClientRun,
} from "#src/lib/explore/explore-client-runs.ts";
import type { ExploreRunIdentity } from "#src/lib/explore/explore-run-completion.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

const RECONNECT_DELAYS_MS = [250, 750, 1500, 3000];

type UpdateRuns = (
  update: (
    current: Map<string, ExploreClientRun>,
  ) => Map<string, ExploreClientRun>,
) => void;

export function useExploreRunObserver(input: {
  finishRun: (
    summary: ExploreRunIdentity,
    outcome: ExploreRunOutcome,
  ) => Promise<void>;
  updateRuns: UpdateRuns;
  setErrors: Dispatch<SetStateAction<Map<string, string>>>;
}): {
  observe: (summary: ExploreActiveRun) => void;
  reconcileMissingRun: (summary: ExploreRunIdentity) => Promise<void>;
  observedRunIds: () => ReadonlySet<string>;
} {
  const { finishRun, updateRuns, setErrors } = input;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const controllersRef = useRef(new Map<string, AbortController>());
  const reconcilingRef = useRef(new Set<string>());

  const fetchRunOutcome = useCallback(
    async (runId: string): Promise<ExploreRunOutcome | null> => {
      const result = ExploreRunOutcomeResultSchema.parse(
        await queryClient.query({
          ...trpc.explore.runOutcome.queryOptions({ runId }),
          staleTime: 0,
        }),
      );
      return result.outcome;
    },
    [queryClient, trpc.explore.runOutcome],
  );

  const observe = useCallback(
    (summary: ExploreActiveRun): void => {
      if (controllersRef.current.has(summary.runId)) return;
      const controller = new AbortController();
      controllersRef.current.set(summary.runId, controller);

      void (async () => {
        try {
          await observeExploreRunUntilFinished({
            summary,
            controller,
            observeRun: observeExploreRun,
            fetchActiveRuns: async () =>
              await queryClient.query({
                ...trpc.explore.activeRuns.queryOptions(),
                staleTime: 0,
              }),
            fetchRunOutcome,
            finishRun,
            updateRuns,
            setErrors,
          });
        } catch (error) {
          Sentry.captureException(error);
        } finally {
          controllersRef.current.delete(summary.runId);
        }
      })();
    },
    [
      fetchRunOutcome,
      finishRun,
      queryClient,
      setErrors,
      trpc.explore.activeRuns,
      updateRuns,
    ],
  );

  const reconcileMissingRun = useCallback(
    async (summary: ExploreRunIdentity): Promise<void> => {
      if (
        controllersRef.current.has(summary.runId) ||
        reconcilingRef.current.has(summary.runId)
      ) {
        return;
      }
      reconcilingRef.current.add(summary.runId);
      try {
        const confirmed = await queryClient.query({
          ...trpc.explore.activeRuns.queryOptions(),
          staleTime: 0,
        });
        if (
          confirmed.some((run) => run.runId === summary.runId) ||
          controllersRef.current.has(summary.runId)
        ) {
          return;
        }
        const outcome = await fetchRunOutcome(summary.runId);
        if (controllersRef.current.has(summary.runId)) return;
        await finishRun(summary, outcome ?? "interrupted");
      } catch {
        // A temporary discovery failure leaves the running marker intact. The
        // next successful active-runs response will reconcile it again.
      } finally {
        reconcilingRef.current.delete(summary.runId);
      }
    },
    [fetchRunOutcome, finishRun, queryClient, trpc.explore.activeRuns],
  );

  const observedRunIds = useCallback(
    (): ReadonlySet<string> => new Set(controllersRef.current.keys()),
    [],
  );

  useEffect(
    () => () => {
      for (const controller of controllersRef.current.values()) {
        controller.abort();
      }
      controllersRef.current.clear();
    },
    [],
  );

  return { observe, reconcileMissingRun, observedRunIds };
}

type ObserveExploreRunInput = {
  summary: ExploreActiveRun;
  controller: AbortController;
  observeRun: typeof observeExploreRun;
  fetchActiveRuns: () => Promise<ExploreActiveRun[]>;
  fetchRunOutcome: (runId: string) => Promise<ExploreRunOutcome | null>;
  finishRun: (
    summary: ExploreRunIdentity,
    outcome: ExploreRunOutcome,
  ) => Promise<void>;
  updateRuns: UpdateRuns;
  setErrors: Dispatch<SetStateAction<Map<string, string>>>;
};

async function observeRunAttempt(
  input: Pick<
    ObserveExploreRunInput,
    "summary" | "controller" | "observeRun" | "updateRuns" | "setErrors"
  >,
): Promise<ExploreRunOutcome | null> {
  const { summary, controller, observeRun, updateRuns, setErrors } = input;
  const terminal: { outcome: ExploreRunOutcome | null } = { outcome: null };
  try {
    await observeRun({
      runId: summary.runId,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type === "error") {
          setErrors((current) => setRunError(current, summary, event.message));
        } else if (event.type === "done") {
          terminal.outcome = event.outcome;
        } else {
          updateRuns((current) => applyRunEvent(current, summary, event));
        }
      },
    });
  } catch {
    return null;
  }
  return terminal.outcome;
}

type DisconnectedRunStatus =
  | { kind: "active" }
  | { kind: "retry" }
  | { kind: "missing" }
  | { kind: "finished"; outcome: ExploreRunOutcome };

async function checkDisconnectedRun(
  runId: string,
  fetchActiveRuns: () => Promise<ExploreActiveRun[]>,
  fetchRunOutcome: (runId: string) => Promise<ExploreRunOutcome | null>,
): Promise<DisconnectedRunStatus> {
  let discovered: ExploreActiveRun[];
  try {
    discovered = await fetchActiveRuns();
  } catch {
    return { kind: "retry" };
  }
  if (discovered.some((run) => run.runId === runId)) {
    return { kind: "active" };
  }

  let outcome: ExploreRunOutcome | null;
  try {
    outcome = await fetchRunOutcome(runId);
  } catch {
    return { kind: "retry" };
  }
  if (outcome !== null) {
    return { kind: "finished", outcome };
  }
  return { kind: "missing" };
}

async function waitReconnectDelay(attempt: number): Promise<void> {
  const delay =
    RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)] ??
    3000;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, delay);
  });
}

async function reconcileAfterDisconnect(
  input: Pick<
    ObserveExploreRunInput,
    "summary" | "fetchActiveRuns" | "fetchRunOutcome" | "finishRun"
  >,
  state: { missingConfirmations: number },
): Promise<boolean> {
  const status = await checkDisconnectedRun(
    input.summary.runId,
    input.fetchActiveRuns,
    input.fetchRunOutcome,
  );
  if (status.kind === "active") {
    state.missingConfirmations = 0;
    return false;
  }
  if (status.kind === "finished") {
    await input.finishRun(input.summary, status.outcome);
    return true;
  }
  if (status.kind === "missing") {
    state.missingConfirmations += 1;
    if (state.missingConfirmations >= 2) {
      await input.finishRun(input.summary, "interrupted");
      return true;
    }
  }
  return false;
}

export async function observeExploreRunUntilFinished(
  input: ObserveExploreRunInput,
): Promise<void> {
  const { summary, controller, finishRun } = input;
  let attempt = 0;
  const state = { missingConfirmations: 0 };
  while (!observerWasAborted(controller.signal)) {
    const terminalOutcome = await observeRunAttempt(input);
    if (terminalOutcome !== null) {
      await finishRun(summary, terminalOutcome);
      return;
    }
    if (observerWasAborted(controller.signal)) return;

    await waitReconnectDelay(attempt);
    attempt += 1;
    if (observerWasAborted(controller.signal)) return;

    if (await reconcileAfterDisconnect(input, state)) return;
  }
}

function applyRunEvent(
  current: Map<string, ExploreClientRun>,
  summary: ExploreActiveRun,
  event: Parameters<typeof applyStreamEvent>[1],
): Map<string, ExploreClientRun> {
  const existing = current.get(summary.conversationId);
  if (existing === undefined) return current;
  return setExploreClientRun(current, summary.conversationId, {
    ...existing,
    turn: applyStreamEvent(existing.turn, event),
  });
}

function setRunError(
  current: Map<string, string>,
  summary: ExploreActiveRun,
  message: string,
): Map<string, string> {
  const next = new Map(current);
  next.set(summary.conversationId, message);
  return next;
}

function observerWasAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}
