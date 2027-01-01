import { useQuery } from "@tanstack/react-query";
import {
  Globe,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { createElement, useEffect, useRef, useState } from "react";
import {
  fetchBrowserTabShot,
  usePageVisible,
  useWorkbench,
  type BrowserShotResult,
} from "#src/features/workbench/workbench-context.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

function formatBrowserTabLabel(tab: {
  readonly title: string;
  readonly url: string;
  readonly profileName: string | null;
}): string {
  const base = tab.title.trim() === "" ? tab.url : tab.title.trim();
  const short = base.length > 54 ? `${base.slice(0, 51)}…` : base;
  return tab.profileName === null ? short : `${short} (${tab.profileName})`;
}

type LiveTab = {
  readonly tabId: string;
  readonly profileName: string | null;
  readonly headed: boolean;
  readonly url: string;
  readonly title: string;
  readonly secretLocked: boolean;
  readonly lastActiveAt: string;
};

type ShotSnapshot = {
  readonly blob: Blob | null;
  readonly kind: BrowserShotResult["kind"] | null;
  readonly error: string | null;
  readonly pending: boolean;
};

function KvmButton(p: { readonly label: string; readonly primary?: boolean }) {
  const { hasKvm, openKvm } = useWorkbench();
  if (!hasKvm) return null;
  const cls =
    p.primary === true
      ? "iris-btn iris-btn-primary iris-btn-sm"
      : "iris-btn iris-btn-sm";
  return (
    <button type="button" className={cls} onClick={openKvm}>
      <Monitor size={13} aria-hidden="true" /> {p.label}
    </button>
  );
}

function LiveScreenshotImg(p: { readonly blob: Blob; readonly alt: string }) {
  const imgRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = imgRef.current;
    if (img === null) return;
    const url = URL.createObjectURL(p.blob);
    img.src = url;
    return () => {
      img.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [p.blob]);
  return <img ref={imgRef} alt={p.alt} className="iris-wb-browser-img" />;
}

function StageNotice(props: {
  readonly text: string;
  readonly isError?: boolean;
  readonly action?: readonly [string, () => void];
}) {
  const cls =
    props.isError === true ? "iris-error-banner" : "iris-message-meta";
  return (
    <div className="iris-wb-empty">
      <p className={cls} role={props.isError === true ? "alert" : undefined}>
        {props.text}
      </p>
      {props.action !== undefined && (
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={props.action[1]}
        >
          <RefreshCw size={13} aria-hidden="true" /> {props.action[0]}
        </button>
      )}
    </div>
  );
}

function BrowserStage(props: {
  readonly tab: LiveTab;
  readonly paused: boolean;
  readonly shot: ShotSnapshot;
  readonly onRefresh: () => void;
}) {
  const { shot } = props;
  if (shot.kind === "gone") {
    return (
      <StageNotice
        text="This browser tab closed."
        action={["Refresh tabs", props.onRefresh]}
      />
    );
  }
  if (shot.blob === null) {
    const waitingText =
      shot.kind === "locked"
        ? "Waiting for live frame…"
        : (shot.error ??
          (shot.pending ? "Capturing live frame…" : "Waiting for frame…"));
    const needsRetry = shot.error !== null || shot.kind === "locked";
    return (
      <StageNotice
        text={waitingText}
        isError={shot.error !== null}
        {...(needsRetry
          ? { action: ["Retry preview", props.onRefresh] as const }
          : {})}
      />
    );
  }
  const title = props.tab.title.trim();
  const alt = title === "" ? "Live browser preview" : `Live view of ${title}`;
  return (
    <>
      <LiveScreenshotImg blob={shot.blob} alt={alt} />
      <span
        className="iris-wb-live-badge"
        data-paused={props.paused ? "true" : "false"}
      >
        <span className="iris-browser-live-dot" aria-hidden="true" />
        {props.paused ? "Paused" : "Live"}
      </span>
    </>
  );
}

function BrowserFooter(p: { readonly tab: LiveTab }) {
  const ms = Date.parse(p.tab.lastActiveAt);
  const at = Number.isNaN(ms)
    ? ""
    : new Intl.DateTimeFormat(undefined, { timeStyle: "medium" }).format(ms);
  return (
    <div className="iris-wb-path-row">
      <div className="iris-wb-browser-meta">
        {p.tab.title !== "" && (
          <strong className="iris-wb-title">{p.tab.title}</strong>
        )}
        <div className="iris-message-meta">
          <span className="iris-pill">
            {p.tab.headed ? "Headed" : "Headless"}
          </span>
          {p.tab.profileName !== null && (
            <span className="iris-pill">{p.tab.profileName}</span>
          )}
          {at !== "" && <span>Updated {at}</span>}
        </div>
      </div>
    </div>
  );
}

type BrowserLiveCommonProps = {
  readonly tabs: readonly LiveTab[];
  readonly activeTab: LiveTab;
  readonly paused: boolean;
  readonly onSelectTab: (tabId: string) => void;
  readonly onTogglePaused: () => void;
  readonly onRefresh: () => void;
};

const SUPPORTS_BASE_SELECT =
  typeof CSS !== "undefined" && CSS.supports("appearance", "base-select");

function BrowserLiveToolbar(props: BrowserLiveCommonProps) {
  const pauseLabel = props.paused
    ? "Resume live preview"
    : "Pause live preview";
  const PauseIcon = props.paused ? Play : Pause;
  return (
    <>
      {props.tabs.length > 1 && (
        <div className="iris-wb-tab-row">
          <select
            name="browser-tab"
            className="iris-native-select iris-wb-select"
            aria-label="Active browser tab"
            value={props.activeTab.tabId}
            onChange={(e) => {
              props.onSelectTab(e.target.value);
            }}
          >
            {SUPPORTS_BASE_SELECT ? (
              <button type="button">{createElement("selectedcontent")}</button>
            ) : null}
            {props.tabs.map((tab) => (
              <option key={tab.tabId} value={tab.tabId}>
                {formatBrowserTabLabel(tab)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="iris-wb-browser-toolbar">
        <input
          type="text"
          readOnly
          value={props.activeTab.url}
          aria-label="Current browser URL"
          data-iris-tooltip={props.activeTab.url}
          className="iris-wb-url-input"
        />
        {props.activeTab.secretLocked && (
          <span className="iris-pill iris-wb-vault-chip" role="status">
            <ShieldCheck size={12} aria-hidden="true" /> Vault fill active
          </span>
        )}
        <button
          type="button"
          className="iris-ui-util-btn"
          aria-label={pauseLabel}
          aria-pressed={props.paused}
          data-iris-tooltip={pauseLabel}
          onClick={props.onTogglePaused}
        >
          <PauseIcon size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-ui-util-btn"
          aria-label="Refresh browser preview"
          data-iris-tooltip="Refresh"
          onClick={props.onRefresh}
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
        <KvmButton label="Jobs Desktop" />
      </div>
    </>
  );
}

function useBrowserTabShot(tabId: string, paused: boolean, tick: number) {
  const isPageVisible = usePageVisible();
  const q = useQuery({
    queryKey: ["iris-browser-screenshot", tabId, tick],
    queryFn: ({ signal }) => fetchBrowserTabShot(tabId, signal),
    refetchInterval: !paused && isPageVisible ? 1500 : false,
    staleTime: 0,
    gcTime: 5000,
    retry: false,
  });
  return {
    blob: q.data?.kind === "image" ? q.data.blob : null,
    kind: q.data?.kind ?? null,
    error: q.error?.message ?? null,
    pending: q.isPending,
  };
}

function BrowserLiveActive(
  props: BrowserLiveCommonProps & {
    readonly listError: boolean;
    readonly tick: number;
  },
) {
  const { activeTab, paused } = props;
  const shot = useBrowserTabShot(activeTab.tabId, paused, props.tick);
  return (
    <div className="iris-wb-browser">
      {props.listError && (
        <div className="iris-status-banner">
          Showing last tab list; live refresh failed.
        </div>
      )}
      <BrowserLiveToolbar {...props} />
      <div className="iris-wb-browser-stage">
        <BrowserStage
          tab={activeTab}
          paused={paused}
          shot={shot}
          onRefresh={props.onRefresh}
        />
      </div>
      {shot.blob !== null && shot.error !== null && (
        <div className="iris-status-banner">
          Showing last captured frame; update failed.
        </div>
      )}
      <BrowserFooter tab={activeTab} />
    </div>
  );
}

export function BrowserLiveView(props: {
  readonly initialTabId?: string | undefined;
}) {
  const trpc = useTRPC();
  const isPageVisible = usePageVisible();
  const [picked, setPicked] = useState<
    readonly [string | undefined, string] | null
  >(null);
  const [paused, setPaused] = useState(false);
  const [tick, setTick] = useState(0);
  const liveQuery = useQuery({
    ...trpc.host.browserLive.queryOptions(),
    refetchInterval: !paused && isPageVisible ? 2500 : false,
  });
  const handleRefresh = () => {
    void liveQuery.refetch();
    setTick((prev) => prev + 1);
  };
  if (liveQuery.isPending)
    return <StageNotice text="Checking live browser sessions…" />;
  if (liveQuery.error !== null && liveQuery.data === undefined) {
    return (
      <StageNotice
        text={liveQuery.error.message}
        isError
        action={["Retry", handleRefresh]}
      />
    );
  }
  const tabs: readonly LiveTab[] = liveQuery.data.tabs;
  const selectedId =
    picked !== null && picked[0] === props.initialTabId
      ? picked[1]
      : (props.initialTabId ?? null);
  const activeTab =
    tabs.find((tab) => tab.tabId === selectedId) ?? tabs[0] ?? null;
  if (activeTab === null) {
    return (
      <div className="iris-wb-empty">
        <Globe size={28} aria-hidden="true" />
        <p>
          No active browser sessions. Ask Iris to browse a site and it will
          appear live here.
        </p>
        {!liveQuery.data.available && (
          <p className="iris-message-meta">
            Browser daemon is currently offline.
          </p>
        )}
        <KvmButton label="Open Jobs Desktop" />
      </div>
    );
  }
  return (
    <BrowserLiveActive
      tabs={tabs}
      activeTab={activeTab}
      listError={liveQuery.error !== null}
      paused={paused}
      tick={tick}
      onSelectTab={(tabId) => {
        setPicked([props.initialTabId, tabId]);
      }}
      onTogglePaused={() => {
        setPaused((prev) => !prev);
      }}
      onRefresh={handleRefresh}
    />
  );
}
