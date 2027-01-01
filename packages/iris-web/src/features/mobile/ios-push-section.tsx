import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Send } from "lucide-react";
import { changePush, pushStatus } from "#src/sync/ios-bridge.ts";

const queryKey = ["iris-ios-push-status"] as const;

export function IosPushSection() {
  const client = useQueryClient();
  const status = useQuery({
    queryKey,
    queryFn: pushStatus,
    networkMode: "always",
    staleTime: 0,
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const action = useMutation({
    mutationFn: changePush,
    networkMode: "always",
    onSuccess: (next) => {
      if (next !== null) client.setQueryData(queryKey, next);
    },
    onError: () => client.invalidateQueries({ queryKey }),
  });
  return (
    <div className="iris-ui-stack">
      <strong>iPhone Notifications</strong>
      <LoadingBlock
        values={{ push: Loaded.fromQuery(status) }}
        fallback={<span role="status">Checking notification settings…</span>}
        renderError={() => (
          <button
            type="button"
            className="iris-btn"
            onClick={() => void status.refetch()}
          >
            Retry checking notifications
          </button>
        )}
      >
        {({ push }, meta) => {
          const blocked = push.permission === "denied";
          const enabled = push.enabled && push.permission === "authorized";
          const busy = action.isPending || status.isFetching;
          const Icon = enabled ? BellOff : Bell;
          return (
            <>
              <p className="iris-message-meta" style={{ margin: 0 }}>
                {blocked
                  ? "Allow notifications for Iris in iPhone Settings."
                  : "Get alerts for approvals, questions, plans, heartbeats and longer replies. Message text stays private."}
              </p>
              {meta.errors.length > 0 && (
                <span role="status">
                  Showing the last known settings. Refresh failed.
                </span>
              )}
              <div
                className="iris-ui-row"
                style={{ gap: "0.5rem", flexWrap: "wrap" }}
              >
                <button
                  type="button"
                  className={enabled ? "iris-btn" : "iris-btn iris-btn-primary"}
                  disabled={busy}
                  onClick={() => {
                    action.mutate(
                      blocked
                        ? "openSettings"
                        : enabled
                          ? "disablePush"
                          : "enablePush",
                    );
                  }}
                >
                  <Icon size={15} aria-hidden="true" />
                  {blocked
                    ? "Open Settings"
                    : enabled
                      ? "Disable Notifications"
                      : "Enable Notifications"}
                </button>
                {enabled && (
                  <button
                    type="button"
                    className="iris-btn"
                    disabled={busy}
                    onClick={() => {
                      action.mutate("testPush");
                    }}
                  >
                    <Send size={14} aria-hidden="true" /> Send Test Notification
                  </button>
                )}
              </div>
              {action.isPending && (
                <span role="status">Contacting iPhone…</span>
              )}
              {action.isError && (
                <span role="alert" className="iris-error-banner">
                  {action.error.message.includes("Apple push is not configured")
                    ? "Iris needs its Apple push key before notifications can be enabled."
                    : "Couldn’t complete that request. Check your Tailscale connection and try again."}
                </span>
              )}
              {action.isSuccess && action.variables === "testPush" && (
                <span role="status">Test notification sent.</span>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </div>
  );
}
