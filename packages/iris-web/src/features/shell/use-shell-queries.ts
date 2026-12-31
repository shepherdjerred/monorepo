import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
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
const NON_CHAT_ROUTES = new Set(["library", "brain", "new"]);
const SIDEBAR_COLLAPSED_KEY = "iris.sidebarCollapsed";
const SIDEBAR_WIDTH_KEY = "iris.sidebarWidth";

export const SIDEBAR_WIDTH_DEFAULT = 260;
export const SIDEBAR_WIDTH_MIN = 200;
export const SIDEBAR_WIDTH_MAX = 420;

const poll = (staleTime: number, refetchInterval: number) => ({
  staleTime,
  refetchInterval,
  refetchIntervalInBackground: false,
});

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(
    SIDEBAR_WIDTH_MAX,
    Math.max(SIDEBAR_WIDTH_MIN, Math.round(width)),
  );
}

export function resolveSidebarResizeKey(
  key: string,
  width: number,
  shiftKey: boolean,
): number | "reset" | null {
  const step = shiftKey ? 4 : 16;
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(width - step);
    case "ArrowRight":
      return clampSidebarWidth(width + step);
    case "Home":
      return SIDEBAR_WIDTH_MIN;
    case "End":
      return SIDEBAR_WIDTH_MAX;
    case "Enter":
      return "reset";
    default:
      return null;
  }
}

function readSidebarWidth(): number {
  try {
    const raw = globalThis.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw === null) return SIDEBAR_WIDTH_DEFAULT;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampSidebarWidth(parsed)
      : SIDEBAR_WIDTH_DEFAULT;
  } catch {
    return SIDEBAR_WIDTH_DEFAULT;
  }
}

function persistSidebarWidth(width: number): void {
  try {
    globalThis.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  } catch {
    // Ignore storage restrictions.
  }
}

function readSidebarCollapsed(): boolean {
  try {
    return globalThis.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  } catch {
    return false;
  }
}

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

export function useDraftSessionIds(): Set<string> {
  const [draftIds, setDraftIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const ids = await listDraftSessionIds();
      if (active) setDraftIds(ids);
    };
    void refresh();
    const unsub = subscribeDraftChanges((sessionId, text) => {
      setDraftIds((prev) => {
        const next = new Set(prev);
        if (text.trim() === "") next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);
  return draftIds;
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

export function useShellQueries(options: {
  readonly activeSessionId: string;
  readonly onHeartbeatRun: () => void;
}) {
  const { activeSessionId, onHeartbeatRun } = options;
  const trpc = useTRPC();
  const client = useTRPCClient();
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
    ...poll(30_000, 60_000),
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
  const invalidateSession = (sessionId: string) => {
    void queryClient.invalidateQueries({ queryKey: listKey });
    void queryClient.invalidateQueries({
      queryKey: trpc.sessions.get.queryKey({ sessionId }),
    });
  };

  const heartbeatMutation = useMutation({
    mutationFn: () => client.heartbeat.runNow.mutate(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: trpc.heartbeat.status.queryKey(),
      });
      invalidateSession("home");
      onHeartbeatRun();
      announceStatus("Ran Iris heartbeat check.");
    },
  });

  const markReadMutation = useMutation({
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

  const ctxMetrics = deriveContextMetrics(contextInspectQuery.data);
  return {
    sessions: sessionsQuery.data ?? EMPTY_SESSIONS,
    pendingCount: pendingApprovalsQuery.data?.length ?? 0,
    macosPrompts: macosPromptsQuery.data?.prompts ?? [],
    browserTabs: browserLiveQuery.data?.tabs ?? [],
    kvmEmbedUrl: hostInfoQuery.data?.kvmEmbedUrl ?? null,
    vaultUrl: hostInfoQuery.data?.vaultUrl ?? null,
    vaultItemCount: vaultSummaryQuery.data?.summary?.itemsCount ?? null,
    contextTokens: ctxMetrics.projectedTokens,
    contextXlThreshold: ctxMetrics.xlThreshold,
    contextNearXl: ctxMetrics.nearXl,
    billingFooter: deriveBillingFooter(billingSummaryQuery.data),
    heartbeatMutation,
    markReadMutation,
  };
}

export function useShellModalState() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] =
    useState(readSidebarCollapsed);
  const [sidebarWidth, setSidebarWidthState] = useState(readSidebarWidth);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [approvalsOpen, setApprovalsOpen] = useState(false);
  const [targetApprovalId, setTargetApprovalId] = useState<string | null>(null);
  const [kvmOpen, setKvmOpen] = useState(false);
  const [kvmRestoreNonce, setKvmRestoreNonce] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [renamingSession, setRenamingSession] = useState<SessionMeta | null>(
    null,
  );
  const [deletingSession, setDeletingSession] = useState<SessionMeta | null>(
    null,
  );

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // Ignore storage restrictions.
      }
      announceStatus(next ? "Collapsed sidebar." : "Expanded sidebar.");
      return next;
    });
  }, []);

  const setSidebarWidth = useCallback((width: number, persist = true) => {
    const clamped = clampSidebarWidth(width);
    setSidebarWidthState(clamped);
    if (persist) persistSidebarWidth(clamped);
  }, []);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidthState(SIDEBAR_WIDTH_DEFAULT);
    persistSidebarWidth(SIDEBAR_WIDTH_DEFAULT);
    announceStatus("Reset sidebar width.");
  }, []);

  return {
    sidebarOpen,
    setSidebarOpen,
    sidebarCollapsed,
    toggleSidebarCollapsed,
    sidebarWidth,
    setSidebarWidth,
    resetSidebarWidth,
    sidebarResizing,
    setSidebarResizing,
    paletteOpen,
    setPaletteOpen,
    approvalsOpen,
    setApprovalsOpen,
    targetApprovalId,
    setTargetApprovalId,
    closeApprovals: () => {
      setApprovalsOpen(false);
      setTargetApprovalId(null);
    },
    kvmOpen,
    setKvmOpen,
    kvmRestoreNonce,
    openKvm: () => {
      setKvmOpen(true);
      setKvmRestoreNonce((n) => n + 1);
    },
    settingsOpen,
    setSettingsOpen,
    shortcutsOpen,
    setShortcutsOpen,
    usageOpen,
    setUsageOpen,
    renamingSession,
    setRenamingSession,
    deletingSession,
    setDeletingSession,
  };
}
