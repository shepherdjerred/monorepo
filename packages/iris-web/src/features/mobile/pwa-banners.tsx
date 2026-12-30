import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Send, Trash2, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import {
  getNotificationPermission,
  getNotificationsEnabled,
  requestNotificationPermission,
  setNotificationsEnabled,
} from "#src/sync/notifications.ts";
import {
  getCurrentWebPushEndpoint,
  isWebPushSupported,
  pwaShell,
  subscribeToWebPush,
  syncAppBadge,
  unsubscribeFromWebPush,
  usePwaShellSnapshot,
} from "#src/sync/pwa-shell.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

type PermState = NotificationPermission | "unsupported";
type Msg = { readonly err: boolean; readonly text: string } | null;
const BANNER_M = { margin: "0.4rem 1rem 0" } as const;
const ROW_SP = { justifyContent: "space-between", gap: "0.5rem" } as const;
const M0 = { margin: 0 } as const;
const EP_KEY = ["iris-web-push-endpoint"] as const;
const SWITCH_ATTR: Readonly<Record<string, string>> = { switch: "" };

export function PwaStatusBanners(p: { readonly badgeCount: number }) {
  const snap = usePwaShellSnapshot();
  useEffect(() => {
    syncAppBadge(p.badgeCount);
  }, [p.badgeCount]);
  if (!snap.isOffline && !snap.updateAvailable) return null;
  return (
    <>
      {snap.isOffline && (
        <div className="iris-status-banner" role="status" style={BANNER_M}>
          <WifiOff size={14} aria-hidden="true" />
          <span>Offline — Iris will reconnect when network returns.</span>
        </div>
      )}
      {snap.updateAvailable && (
        <div className="iris-status-banner" role="status" style={BANNER_M}>
          <span style={{ flex: 1 }}>A newer version of Iris is ready.</span>
          <button
            type="button"
            className="iris-btn iris-btn-primary iris-btn-sm"
            onClick={pwaShell.applyUpdate}
          >
            Reload
          </button>
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            onClick={pwaShell.dismissUpdate}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function pushPill(canUse: boolean, perm: PermState, subscribed: boolean) {
  if (!canUse) return ["Unavailable", "iris-pill"] as const;
  if (perm === "denied")
    return ["Blocked", "iris-pill iris-pill-warn"] as const;
  if (subscribed) return ["Subscribed", "iris-pill iris-pill-accent"] as const;
  return ["Off", "iris-pill"] as const;
}

function DesktopTabToggle(p: {
  readonly perm: PermState;
  readonly onPerm: (n: PermState) => void;
}) {
  const [on, setOn] = useState(getNotificationsEnabled);
  const disabled = p.perm === "unsupported" || p.perm === "denied";
  const toggle = async (checked: boolean) => {
    if (disabled) return;
    const ask = checked && p.perm !== "granted";
    const next = ask ? await requestNotificationPermission() : p.perm;
    p.onPerm(next);
    setNotificationsEnabled(checked && next === "granted");
    setOn(checked && next === "granted");
  };
  return (
    <label className="iris-ui-checkbox iris-switch-row">
      <span>Notify when tab is in the background</span>
      <input
        type="checkbox"
        className="iris-native-switch"
        checked={p.perm === "granted" && on}
        disabled={disabled}
        onChange={(e) => {
          void toggle(e.target.checked);
        }}
        {...SWITCH_ATTR}
      />
    </label>
  );
}

function usePushState(open: boolean, isStandalonePwa: boolean) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const qc = useQueryClient();
  const [perm, setPerm] = useState<PermState>(getNotificationPermission);
  const [msg, setMsg] = useState<Msg>(null);
  const statusQ = useQuery({
    ...trpc.push.status.queryOptions(),
    enabled: open,
  });
  const epQ = useQuery({
    queryKey: EP_KEY,
    queryFn: getCurrentWebPushEndpoint,
    enabled: open,
  });
  const endpoint = epQ.data ?? null;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/u.test(ua) && !isStandalonePwa;
  const canUse = isWebPushSupported() && !isIos;
  const onError = (e: unknown) => {
    setMsg({ err: true, text: e instanceof Error ? e.message : String(e) });
  };
  const finish = async (nextEp: string | null, text: string) => {
    qc.setQueryData(EP_KEY, nextEp);
    setMsg({ err: false, text });
    await qc.invalidateQueries({ queryKey: trpc.push.status.queryKey() });
  };
  const subscribe = useMutation({
    mutationFn: async () => {
      const key = statusQ.data?.publicKey ?? "";
      if (key === "") throw new Error("Push VAPID key not ready.");
      const next = await requestNotificationPermission();
      setPerm(next);
      if (next !== "granted") throw new Error("Permission denied.");
      const label = /iPhone|iPad/u.test(ua) ? "iOS PWA" : "Browser";
      const sub = await subscribeToWebPush(key);
      await client.push.subscribe.mutate({ ...sub, label });
      return sub.endpoint;
    },
    onSuccess: (ep) => finish(ep, "Push enabled on this device."),
    onError,
  });
  const unsubscribe = useMutation({
    mutationFn: async (target: string) => {
      if (target === endpoint) await unsubscribeFromWebPush();
      await client.push.unsubscribe.mutate({ endpoint: target });
      return target;
    },
    onSuccess: (ep) =>
      finish(ep === endpoint ? null : endpoint, "Push device removed."),
    onError,
  });
  const sendTest = useMutation({
    mutationFn: () => client.push.sendTest.mutate(),
    onSuccess: (r) => {
      const tail = r.failed > 0 ? ` (${String(r.failed)} failed)` : "";
      setMsg({
        err: false,
        text: `Sent to ${String(r.sent)} device(s)${tail}`,
      });
    },
    onError,
  });
  const subs = statusQ.data?.subscriptions ?? [];
  const hasThis =
    endpoint !== null && subs.some((d) => d.endpoint === endpoint);
  const activeEp = hasThis ? endpoint : null;
  const busy =
    subscribe.isPending || unsubscribe.isPending || sendTest.isPending;
  const canEnable = canUse && perm !== "denied" && !statusQ.isPending;
  return {
    perm,
    setPerm,
    endpoint,
    subs,
    canUse,
    isIos,
    off: activeEp === null,
    pill: pushPill(canUse, perm, activeEp !== null),
    msg,
    busy,
    toggleDisabled: busy || (activeEp === null && !canEnable),
    onToggle: () => {
      if (activeEp === null) subscribe.mutate();
      else unsubscribe.mutate(activeEp);
    },
    onTest: () => {
      sendTest.mutate();
    },
    remove: unsubscribe.mutate,
  };
}

export function SettingsPushSection({ open }: { readonly open: boolean }) {
  const snap = usePwaShellSnapshot();
  const s = usePushState(open, snap.isStandalonePwa);
  const Icon = s.off ? Bell : BellOff;
  const unavailableNote = s.isIos
    ? "Add Iris to your iPhone Home Screen to enable push notifications"
    : "Push notifications aren't supported in this browser";
  const toggleBtnClass =
    s.off && !s.toggleDisabled ? "iris-btn iris-btn-primary" : "iris-btn";
  return (
    <div className="iris-ui-stack">
      <div className="iris-ui-row" style={ROW_SP}>
        <strong>Push &amp; Desktop Notifications</strong>
        <span className={s.pill[1]}>{s.pill[0]}</span>
      </div>
      {s.canUse ? null : (
        <p className="iris-message-meta iris-push-unavailable-note" style={M0}>
          {unavailableNote}
        </p>
      )}
      {s.canUse || s.subs.length > 0 ? (
        <div
          className="iris-ui-row"
          style={{ gap: "0.5rem", flexWrap: "wrap" }}
        >
          {s.canUse ? (
            <button
              type="button"
              className={toggleBtnClass}
              disabled={s.toggleDisabled}
              onClick={s.onToggle}
            >
              <Icon size={15} aria-hidden="true" />
              {s.off
                ? "Enable Push on This Device"
                : "Disable Push on This Device"}
            </button>
          ) : null}
          <button
            type="button"
            className="iris-btn"
            disabled={s.busy || s.subs.length === 0}
            onClick={s.onTest}
          >
            <Send size={14} aria-hidden="true" /> Send Test Notification
          </button>
        </div>
      ) : null}
      {s.msg !== null && (
        <p
          className={s.msg.err ? "iris-error-banner" : "iris-message-meta"}
          role={s.msg.err ? "alert" : "status"}
          style={M0}
        >
          {s.msg.text}
        </p>
      )}
      {s.subs.map((sub) => (
        <div key={sub.endpoint} className="iris-ui-row" style={ROW_SP}>
          <span className="iris-message-meta" style={M0}>
            {sub.label || sub.endpointHost}
            {sub.endpoint === s.endpoint ? " (this device)" : ""}
          </span>
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            disabled={s.busy}
            onClick={() => {
              s.remove(sub.endpoint);
            }}
          >
            <Trash2 size={13} aria-hidden="true" /> Remove
          </button>
        </div>
      ))}
      <DesktopTabToggle perm={s.perm} onPerm={s.setPerm} />
    </div>
  );
}
