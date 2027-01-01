import { useQueryClient } from "@tanstack/react-query";
import { useCallback, type RefCallback } from "react";
import { announceStatus } from "#src/sync/announcer.ts";
import { isIrisApp, observeAppNavigation } from "#src/sync/ios-bridge.ts";
import { useTRPC } from "#src/sync/trpc.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export type NavigateSession = (
  sessionId: string,
  messageId?: string,
  options?: { readonly replace?: boolean },
) => void;

type IosNavigationUi = {
  readonly setSidebarOpen: (open: boolean) => void;
  readonly setSettingsOpen: (open: boolean) => void;
  readonly setPaletteOpen: (open: boolean) => void;
  readonly setTargetApprovalId: (id: string | null) => void;
  readonly setApprovalsOpen: (open: boolean) => void;
};

export function useIosNavigation(
  activeSessionId: string,
  navigate: NavigateSession,
  ui: IosNavigationUi,
): RefCallback<HTMLDivElement> {
  const client = useQueryClient();
  const trpc = useTRPC();
  const app = useLatestRef({ activeSessionId, navigate, ui });
  return useCallback(
    (shell) => {
      if (shell === null) return;
      function refresh(sessionId: string) {
        const pending = [
          client.invalidateQueries({ queryKey: trpc.sessions.list.queryKey() }),
          client.invalidateQueries({
            queryKey: trpc.approvals.listPending.queryKey(),
          }),
        ];
        if (!["library", "brain", "new"].includes(sessionId)) {
          pending.push(
            client.invalidateQueries({
              queryKey: trpc.sessions.get.queryKey({ sessionId }),
            }),
          );
        }
        Promise.resolve(Promise.all(pending)).catch(() => {
          console.warn("Iris could not refresh queries after a native event.");
        });
      }
      function resume() {
        if (!document.hidden) refresh(app.current.activeSessionId);
      }
      if (isIrisApp()) document.addEventListener("visibilitychange", resume);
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
    },
    [app, client, trpc],
  );
}
