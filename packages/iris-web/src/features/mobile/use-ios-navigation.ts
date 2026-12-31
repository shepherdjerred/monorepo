import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { useShellModalState } from "#src/features/shell/use-shell-queries.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { isIrisApp, observeAppNavigation } from "#src/sync/ios-bridge.ts";
import { useTRPC } from "#src/sync/trpc.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export type NavigateSession = (
  sessionId: string,
  messageId?: string,
  options?: { readonly replace?: boolean },
) => void;

export function useIosNavigation(
  activeSessionId: string,
  navigate: NavigateSession,
  ui: ReturnType<typeof useShellModalState>,
) {
  const client = useQueryClient();
  const trpc = useTRPC();
  const app = useLatestRef({ activeSessionId, navigate, ui });
  useEffect(() => {
    if (!isIrisApp()) return;
    function refresh(sessionId: string) {
      for (const queryKey of [
        trpc.sessions.list.queryKey(),
        trpc.approvals.listPending.queryKey(),
      ])
        void client.invalidateQueries({ queryKey });
      if (!["library", "brain", "new"].includes(sessionId)) {
        void client.invalidateQueries({
          queryKey: trpc.sessions.get.queryKey({ sessionId }),
        });
      }
    }
    function resume() {
      if (!document.hidden) refresh(app.current.activeSessionId);
    }
    document.addEventListener("visibilitychange", resume);
    const stop = observeAppNavigation((id, approval, replace, target) => {
      const current = app.current;
      current.ui.setSidebarOpen(false);
      current.ui.setSettingsOpen(false);
      current.ui.setPaletteOpen(false);
      current.ui.setTargetApprovalId(target?.approvalId ?? null);
      current.ui.setApprovalsOpen(approval);
      current.navigate(id, undefined, { replace });
      refresh(id);
      if (target?.resolved === true)
        announceStatus("That approval is no longer pending.");
    }, app.current.activeSessionId);
    return () => {
      stop?.();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [app, client, trpc]);
}
