import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  attachGlobalShortcuts,
  type GlobalShortcutHandlers,
} from "#src/features/mobile/shortcuts-dialog.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import {
  listDraftSessionIds,
  subscribeDraftChanges,
} from "#src/sync/drafts-db.ts";
import { updateFaviconBadge } from "#src/sync/notifications.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const EMPTY_SESSIONS: readonly SessionMeta[] = [];
const EMPTY_TAGS: readonly Tag[] = [];
const EMPTY_DRAFT_IDS = new Set<string>();
const NON_CHAT_ROUTES = new Set(["library", "brain", "new"]);

let draftIdsSnapshot = new Set<string>();
const draftIdsListeners = new Set<() => void>();
let unsubscribeDraftsSource: (() => void) | null = null;
let draftIdsLoadToken = 0;

function invalidateQueryInBackground(
  queryClient: ReturnType<typeof useQueryClient>,
  queryKey: readonly unknown[],
): void {
  Promise.resolve(queryClient.invalidateQueries({ queryKey })).catch(
    (error: unknown) => {
      console.error("[iris] Failed to invalidate shell query:", error);
    },
  );
}

function notifyDraftIdsListeners(): void {
  for (const listener of draftIdsListeners) listener();
}

async function refreshDraftIds(token: number): Promise<void> {
  const ids = await listDraftSessionIds();
  if (token !== draftIdsLoadToken || draftIdsListeners.size === 0) return;
  draftIdsSnapshot = ids;
  notifyDraftIdsListeners();
}

function subscribeDraftIdsStore(listener: () => void): () => void {
  draftIdsListeners.add(listener);
  if (unsubscribeDraftsSource === null) {
    draftIdsLoadToken += 1;
    const token = draftIdsLoadToken;
    unsubscribeDraftsSource = subscribeDraftChanges((sessionId, text) => {
      const next = new Set(draftIdsSnapshot);
      if (text.trim() === "") next.delete(sessionId);
      else next.add(sessionId);
      draftIdsSnapshot = next;
      notifyDraftIdsListeners();
    });
    Promise.resolve(refreshDraftIds(token)).catch((error: unknown) => {
      console.error("[iris] Failed to load draft session IDs:", error);
    });
  }
  return () => {
    draftIdsListeners.delete(listener);
    if (unsubscribeDraftsSource !== null && draftIdsListeners.size === 0) {
      draftIdsLoadToken += 1;
      unsubscribeDraftsSource();
      unsubscribeDraftsSource = null;
    }
  };
}

const getDraftIdsSnapshot = () => draftIdsSnapshot;
const getServerDraftIdsSnapshot = () => EMPTY_DRAFT_IDS;

const poll = (staleTime: number, refetchInterval: number) => ({
  staleTime,
  refetchInterval,
  refetchIntervalInBackground: false,
});

function deriveContextMetrics(
  contextData:
    | {
        readonly estimatedTokens: number;
        readonly projectedInputTokens?: number;
        readonly xlThresholdTokens?: number | null;
      }
    | undefined,
) {
  const xlThreshold = contextData?.xlThresholdTokens ?? null;
  const projectedTokens =
    contextData?.projectedInputTokens ?? contextData?.estimatedTokens ?? null;
  const nearXl =
    xlThreshold !== null &&
    projectedTokens !== null &&
    projectedTokens >= Math.floor(xlThreshold * 0.72);
  return { projectedTokens, xlThreshold, nearXl };
}

function deriveBillingFooter(
  billing:
    | {
        readonly billingMode: "api" | "subscription";
        readonly spend24hUsd: number;
        readonly budgets: readonly {
          readonly scope: "iris_key" | "shared";
          readonly remainingUsd: number;
          readonly hardLimitUsd: number;
        }[];
      }
    | undefined,
) {
  if (billing === undefined) return null;
  const primary =
    billing.budgets.find((b) => b.scope === "iris_key") ??
    billing.budgets[0] ??
    null;
  return {
    billingMode: billing.billingMode,
    spend24hUsd: billing.spend24hUsd,
    remainingBudgetUsd: primary?.remainingUsd ?? null,
    hardLimitUsd: primary?.hardLimitUsd ?? null,
  };
}

function extractHostFields<TBuild>(
  hostInfo:
    | {
        readonly build?: TBuild | null;
        readonly kvmEmbedUrl?: string | null;
        readonly vaultUrl?: string | null;
      }
    | undefined,
  vaultSummary:
    | { readonly summary?: { readonly itemsCount?: number } | null }
    | undefined,
) {
  return {
    buildInfo: hostInfo?.build ?? null,
    kvmEmbedUrl: hostInfo?.kvmEmbedUrl ?? null,
    vaultUrl: hostInfo?.vaultUrl ?? null,
    vaultItemCount: vaultSummary?.summary?.itemsCount ?? null,
  };
}

export function useDraftSessionIds(): Set<string> {
  return useSyncExternalStore(
    subscribeDraftIdsStore,
    getDraftIdsSnapshot,
    getServerDraftIdsSnapshot,
  );
}

export function useGlobalShortcuts(options: GlobalShortcutHandlers): void {
  const handlersRef = useLatestRef(options);
  useEffect(
    () => attachGlobalShortcuts(() => handlersRef.current),
    [handlersRef],
  );
}

export function useShellSlashEvents(options: {
  readonly onRunHeartbeat: () => void;
}): void {
  const { onRunHeartbeat } = options;
  useEffect(() => {
    globalThis.addEventListener("iris:run-heartbeat", onRunHeartbeat);
    return () => {
      globalThis.removeEventListener("iris:run-heartbeat", onRunHeartbeat);
    };
  }, [onRunHeartbeat]);
}

export function useApprovalDocumentTitle(
  pageTitle: string,
  pendingCount: number,
  macosPromptCount = 0,
): void {
  useEffect(() => {
    const baseTitle = `${pageTitle} · Iris`;
    const total = pendingCount + macosPromptCount;
    updateFaviconBadge(total);
    document.title =
      pendingCount === 0 && macosPromptCount > 0
        ? `(${String(macosPromptCount)}) macOS Prompt · Iris`
        : total > 0
          ? `(${String(total)}) Approval · Iris`
          : baseTitle;
    return () => {
      document.title = baseTitle;
      updateFaviconBadge(0);
    };
  }, [pageTitle, pendingCount, macosPromptCount]);
}

function useHeartbeatShellState(options: {
  readonly onHeartbeatRun: () => void;
  readonly invalidateHome: () => void;
}) {
  const { onHeartbeatRun, invalidateHome } = options;
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();

  const statusKey = trpc.heartbeat.status.queryKey();
  const prevRunningRef = useRef(false);
  const invalidateHomeRef = useLatestRef(invalidateHome);
  const heartbeatStatusQuery = useQuery({
    ...trpc.heartbeat.status.queryOptions(),
    queryFn: async () => {
      const data = await client.heartbeat.status.query();
      if (!data.running && prevRunningRef.current) {
        invalidateHomeRef.current();
      }
      prevRunningRef.current = data.running;
      return data;
    },
    staleTime: 3000,
    refetchInterval: (q) => (q.state.data?.running === true ? 2500 : 10_000),
    refetchIntervalInBackground: false,
  });

  const heartbeatMutation = useMutation({
    mutationFn: () => client.heartbeat.runNow.mutate(),
    onMutate: () => {
      onHeartbeatRun();
      queryClient.setQueryData(statusKey, (prev) => {
        if (prev === undefined) return prev;
        const trigger: typeof prev.runningTrigger = "manual";
        return {
          ...prev,
          running: true,
          runningStartedAt: new Date().toISOString(),
          runningTrigger: trigger,
        };
      });
    },
    onSuccess: () => {
      announceStatus("Ran Iris heartbeat check.");
    },
    onSettled: () => {
      invalidateQueryInBackground(queryClient, statusKey);
      invalidateQueryInBackground(
        queryClient,
        trpc.heartbeat.history.queryKey(),
      );
      invalidateHome();
    },
  });

  const status = heartbeatStatusQuery.data;
  const heartbeatRunning =
    status?.running === true || heartbeatMutation.isPending;

  return {
    heartbeatLive: {
      running: heartbeatRunning,
      trigger:
        status?.runningTrigger ??
        (heartbeatMutation.isPending ? "manual" : null),
      startedAt: status?.runningStartedAt ?? null,
    },
    heartbeatMutation,
  };
}

function useMarkReadMutation(invalidateSession: (sessionId: string) => void) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const listKey = trpc.sessions.list.queryKey();

  return useMutation({
    mutationFn: (input: {
      readonly sessionId: string;
      readonly lastReadSeq: number;
    }) => client.sessions.markRead.mutate({ ...input, unreadCount: 0 }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const previousSessions = queryClient.getQueryData(listKey);
      queryClient.setQueryData(listKey, (current) =>
        current?.map((s) =>
          s.id === input.sessionId
            ? { ...s, lastReadSeq: input.lastReadSeq, unreadCount: 0 }
            : s,
        ),
      );
      return { previousSessions };
    },
    onError: (_error, _input, context) => {
      if (context?.previousSessions !== undefined) {
        queryClient.setQueryData(listKey, context.previousSessions);
      }
      announceStatus("Could not mark conversation read.", "assertive");
    },
    onSuccess: () => {
      announceStatus("Marked conversation read.");
    },
    onSettled: (_data, _error, input) => {
      invalidateSession(input.sessionId);
    },
  });
}

export function useShellQueries(options: {
  readonly activeSessionId: string;
  readonly onHeartbeatRun: () => void;
}) {
  const { activeSessionId, onHeartbeatRun } = options;
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const hostInfoQuery = useQuery({
    ...trpc.host.info.queryOptions(),
    staleTime: 60_000,
  });
  const vaultSummaryQuery = useQuery({
    ...trpc.host.vaultSummary.queryOptions(),
    ...poll(30_000, 60_000),
  });
  const sessionsQuery = useQuery({
    ...trpc.sessions.list.queryOptions(),
    ...poll(4000, 15_000),
  });
  const tagsQuery = useQuery({
    ...trpc.tags.list.queryOptions(),
    ...poll(10_000, 60_000),
  });
  const pendingApprovalsQuery = useQuery({
    ...trpc.approvals.listPending.queryOptions(),
    ...poll(4000, 30_000),
  });
  const contextInspectQuery = useQuery({
    ...trpc.context.inspect.queryOptions({ sessionId: activeSessionId }),
    enabled: !NON_CHAT_ROUTES.has(activeSessionId),
    staleTime: 10_000,
  });
  const billingSummaryQuery = useQuery({
    ...trpc.host.billingSummary.queryOptions(),
    ...poll(15_000, 45_000),
  });
  const macosPromptsQuery = useQuery({
    ...trpc.host.macosPrompts.queryOptions(),
    ...poll(3000, 8000),
  });
  const browserLiveQuery = useQuery({
    ...trpc.host.browserLive.queryOptions(),
    ...poll(5000, 20_000),
  });

  const listKey = trpc.sessions.list.queryKey();
  const invalidateSession = useCallback(
    (sessionId: string) => {
      invalidateQueryInBackground(queryClient, listKey);
      invalidateQueryInBackground(
        queryClient,
        trpc.sessions.get.queryKey({ sessionId }),
      );
    },
    [listKey, queryClient, trpc.sessions.get],
  );
  const invalidateHome = useCallback(() => {
    invalidateSession("home");
  }, [invalidateSession]);

  const { heartbeatLive, heartbeatMutation } = useHeartbeatShellState({
    onHeartbeatRun,
    invalidateHome,
  });
  const markReadMutation = useMarkReadMutation(invalidateSession);

  const hostFields = extractHostFields(
    hostInfoQuery.data,
    vaultSummaryQuery.data,
  );
  const ctxMetrics = deriveContextMetrics(contextInspectQuery.data);
  return {
    ...hostFields,
    sessions: sessionsQuery.data ?? EMPTY_SESSIONS,
    tags: tagsQuery.data ?? EMPTY_TAGS,
    pendingCount: pendingApprovalsQuery.data?.length ?? 0,
    macosPrompts: macosPromptsQuery.data?.prompts ?? [],
    browserTabs: browserLiveQuery.data?.tabs ?? [],
    contextTokens: ctxMetrics.projectedTokens,
    contextXlThreshold: ctxMetrics.xlThreshold,
    contextNearXl: ctxMetrics.nearXl,
    billingFooter: deriveBillingFooter(billingSummaryQuery.data),
    providerLimits: billingSummaryQuery.data?.providerLimits,
    heartbeatLive,
    heartbeatMutation,
    markReadMutation,
  };
}
