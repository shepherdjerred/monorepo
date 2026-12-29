import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import {
  CheckCheck,
  ChevronDown,
  Command,
  Gauge,
  Globe,
  Menu,
  PanelLeftOpen,
  Search,
  ShieldAlert,
  SquarePen,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { ImportedSourceBadge } from "#src/features/import/import-badge.tsx";
import { MobileContextRingButton } from "#src/features/mobile/mobile-composer-chrome.tsx";
import {
  useIsCoarsePointer,
  useIsMobileViewport,
} from "#src/features/mobile/mobile-hooks.ts";
import { MobileChatActionsSheet } from "#src/features/mobile/mobile-sheet.tsx";
import {
  ChatContextMenuRegion,
  type ChatActionHandlers,
} from "#src/features/shell/chat-actions-menu.tsx";
import type { BillingFooterSummary } from "#src/features/shell/settings-billing.tsx";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { WorkspaceFilesButton } from "#src/features/workbench/workspace-files-button.tsx";

type TopBarProps = {
  readonly activeSessionId: string;
  readonly pageTitle: string;
  readonly activeTopic: SessionMeta | undefined;
  readonly activeUnreadCount: number;
  readonly isEmptyTopic: boolean;
  readonly sidebarOpen: boolean;
  readonly sidebarCollapsed: boolean;
  readonly pendingCount: number;
  readonly browserTabCount: number;
  readonly contextTokens: number | null;
  readonly contextXlThreshold: number | null;
  readonly contextNearXl: boolean;
  readonly billingSummary: BillingFooterSummary | null;
  readonly onToggleSidebar: () => void;
  readonly onExpandSidebar: () => void;
  readonly onMarkActiveRead: () => void;
  readonly onOpenContext: () => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenPalette: () => void;
  readonly onNewChat: () => void;
  readonly chatActions: ChatActionHandlers;
};

function supportsInterestFor(): boolean {
  return (
    typeof HTMLButtonElement !== "undefined" &&
    "interestForElement" in HTMLButtonElement.prototype
  );
}

function HintTooltip(p: { readonly id: string; readonly text: string }) {
  return (
    <div id={p.id} role="tooltip" popover="hint" className="iris-hint-tooltip">
      {p.text}
    </div>
  );
}

function TopBarHintButton(p: {
  readonly className?: string;
  readonly label: string;
  readonly hint: string;
  readonly useHint: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const tipId = useId();
  const attrs: Readonly<Record<string, string>> = p.useHint
    ? { interestfor: tipId }
    : {};
  const cls =
    p.className === undefined
      ? "iris-icon-btn"
      : `iris-icon-btn ${p.className}`;
  return (
    <>
      <button
        type="button"
        className={cls}
        aria-label={p.label}
        title={p.useHint && supportsInterestFor() ? undefined : p.hint}
        onClick={p.onClick}
        {...attrs}
      >
        {p.children}
      </button>
      {p.useHint ? <HintTooltip id={tipId} text={p.hint} /> : null}
    </>
  );
}

function formatShortTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);
}

function formatContextTooltip(
  tokens: number | null,
  xl: number | null,
  billing: BillingFooterSummary | null,
): string {
  const tokenPart =
    xl === null
      ? "Usage"
      : `Usage (~${formatShortTokens(tokens ?? 0)} / ${formatShortTokens(xl)} std tier)`;
  if (billing === null) return tokenPart;
  const costPart =
    billing.remainingBudgetUsd === null
      ? `$${billing.spend24hUsd.toFixed(2)} last 24h`
      : `$${billing.remainingBudgetUsd.toFixed(2)} budget left`;
  return `${tokenPart} · API ${costPart}`;
}

function TopBarContextButton({
  contextTokens: tokens,
  contextXlThreshold: xl,
  contextNearXl: nearXl,
  billingSummary,
  onOpenContext,
}: TopBarProps) {
  return (
    <button
      type="button"
      className="iris-quiet-btn"
      title={formatContextTooltip(tokens, xl, billingSummary)}
      onClick={onOpenContext}
    >
      <Gauge size={14} aria-hidden="true" />
      <span>Usage</span>
      {tokens !== null && tokens > 0 ? (
        <span className={nearXl ? "iris-pill iris-pill-warn" : "iris-pill"}>
          {formatShortTokens(tokens)}
          {xl === null ? "" : ` / ${formatShortTokens(xl)}`}
        </span>
      ) : null}
    </button>
  );
}

function TopBarTitle(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly sheetOpen: boolean;
    readonly onOpenSheet: () => void;
  },
) {
  const { pageTitle, activeTopic } = props;
  if (props.activeSessionId === "new")
    return (
      <h1 id="main-heading" tabIndex={-1} className="visually-hidden">
        {pageTitle}
      </h1>
    );
  const heading = (
    <h1 id="main-heading" tabIndex={-1} className="iris-page-heading">
      {pageTitle}
    </h1>
  );
  if (activeTopic === undefined)
    return <div className="iris-topbar-title-group">{heading}</div>;
  const titleContent = (
    <>
      {heading}
      {activeTopic.archivedAt !== null && (
        <span className="iris-pill">Archived</span>
      )}
      <ImportedSourceBadge source={activeTopic.externalSource} />
    </>
  );
  if (props.isMobile) {
    return (
      <button
        type="button"
        className="iris-topbar-title-btn"
        aria-label={`${pageTitle} actions`}
        aria-haspopup="dialog"
        aria-expanded={props.sheetOpen}
        onClick={props.onOpenSheet}
      >
        {titleContent}
        <ChevronDown
          size={14}
          aria-hidden="true"
          className="iris-topbar-title-chevron"
        />
      </button>
    );
  }
  return (
    <ChatContextMenuRegion
      as="div"
      className="iris-topbar-title-group"
      session={activeTopic}
      {...props.chatActions}
    >
      {titleContent}
    </ChatContextMenuRegion>
  );
}

function TopBarStatusPills(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly onOpenBrowserLive: () => void;
  },
) {
  const { activeUnreadCount: unread, pendingCount, browserTabCount } = props;
  const mobile = props.isMobile;
  return (
    <>
      {unread > 0 ? (
        <button
          type="button"
          className="iris-unread-pill-btn"
          aria-label={
            mobile ? `${String(unread)} unread — mark read` : undefined
          }
          title="Clear unread indicator"
          onClick={props.onMarkActiveRead}
        >
          <CheckCheck size={13} aria-hidden="true" />
          <span>
            {mobile ? String(unread) : `${String(unread)} unread · Mark read`}
          </span>
        </button>
      ) : null}
      {pendingCount > 0 ? (
        <button
          type="button"
          className="iris-quiet-btn"
          aria-label={`${String(pendingCount)} pending approvals`}
          onClick={props.onOpenApprovals}
        >
          <ShieldAlert size={14} aria-hidden="true" />
          <span className="iris-pill iris-pill-accent">{pendingCount}</span>
        </button>
      ) : null}
      <WorkspaceFilesButton sessionId={props.activeSessionId} mobile={mobile} />
      {browserTabCount > 0 ? (
        <button
          type="button"
          className="iris-quiet-btn iris-browser-live-btn"
          aria-label={mobile ? "Open live browser preview" : undefined}
          title="Open live browser preview"
          onClick={props.onOpenBrowserLive}
        >
          <Globe size={14} aria-hidden="true" />
          <span className="iris-browser-live-dot" aria-hidden="true" />
          {mobile ? null : <span>Browser</span>}
          {browserTabCount > 1 ? (
            <span className="iris-pill">{browserTabCount}</span>
          ) : null}
        </button>
      ) : null}
    </>
  );
}

function TopBarRight(
  props: TopBarProps & {
    readonly isMobile: boolean;
    readonly useSearchIcon: boolean;
    readonly showNewChat: boolean;
    readonly showContextBtn: boolean;
    readonly onOpenBrowserLive: () => void;
  },
) {
  return (
    <div
      className={
        props.isMobile
          ? "iris-topbar-right iris-topbar-pill-group iris-topbar-pill-right"
          : "iris-topbar-right"
      }
    >
      <TopBarStatusPills {...props} />
      {props.showContextBtn ? (
        props.isMobile ? (
          <MobileContextRingButton
            contextTokens={props.contextTokens}
            contextXlThreshold={props.contextXlThreshold}
            contextNearXl={props.contextNearXl}
            onOpenContext={props.onOpenContext}
          />
        ) : (
          <TopBarContextButton {...props} />
        )
      ) : null}
      <TopBarHintButton
        label="Open quick switcher"
        hint={props.useSearchIcon ? "Search" : "Quick switcher (⌘K)"}
        useHint={!props.useSearchIcon}
        onClick={props.onOpenPalette}
      >
        {props.useSearchIcon ? (
          <Search size={17} aria-hidden="true" />
        ) : (
          <Command size={15} aria-hidden="true" />
        )}
      </TopBarHintButton>
      {props.showNewChat ? (
        <TopBarHintButton
          label="New chat"
          hint="New chat (⌘⇧O)"
          useHint={!props.useSearchIcon}
          onClick={props.onNewChat}
        >
          <SquarePen size={17} aria-hidden="true" />
        </TopBarHintButton>
      ) : null}
    </div>
  );
}

export function TopBar(props: TopBarProps) {
  const { openWorkbench } = useWorkbench();
  const isMobile = useIsMobileViewport();
  const isCoarse = useIsCoarsePointer();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { activeSessionId: sid } = props;
  const isUtilityPage = sid === "library" || sid === "brain";
  const showNewChat =
    !isUtilityPage &&
    sid !== "new" &&
    !props.isEmptyTopic &&
    (isMobile || props.sidebarCollapsed);
  const useSearchIcon = isMobile || isCoarse;
  const sideCls = isMobile
    ? "iris-topbar-left iris-topbar-pill-group iris-topbar-pill-left"
    : "iris-topbar-left";
  return (
    <>
      <div className="iris-topbar-sticky">
        <header className="iris-topbar">
          <div className={sideCls}>
            <button
              type="button"
              className="iris-icon-btn iris-sidebar-toggle"
              aria-label={props.sidebarOpen ? "Close sidebar" : "Open sidebar"}
              aria-expanded={props.sidebarOpen}
              onClick={props.onToggleSidebar}
            >
              <Menu size={18} aria-hidden="true" />
            </button>
            {props.sidebarCollapsed ? (
              <TopBarHintButton
                className="iris-sidebar-expand-btn"
                label="Expand sidebar"
                hint="Expand sidebar (⌘\)"
                useHint={!useSearchIcon}
                onClick={props.onExpandSidebar}
              >
                <PanelLeftOpen size={17} aria-hidden="true" />
              </TopBarHintButton>
            ) : null}
            <TopBarTitle
              {...props}
              isMobile={isMobile}
              sheetOpen={sheetOpen}
              onOpenSheet={() => {
                setSheetOpen(true);
              }}
            />
          </div>
          <TopBarRight
            {...props}
            isMobile={isMobile}
            useSearchIcon={useSearchIcon}
            showNewChat={showNewChat}
            showContextBtn={!isUtilityPage}
            onOpenBrowserLive={() => {
              openWorkbench({ kind: "browser_live" });
            }}
          />
        </header>
      </div>
      {isMobile && props.activeTopic !== undefined ? (
        <MobileChatActionsSheet
          open={sheetOpen}
          topic={props.activeTopic}
          onClose={() => {
            setSheetOpen(false);
          }}
          chatActions={props.chatActions}
        />
      ) : null}
    </>
  );
}
