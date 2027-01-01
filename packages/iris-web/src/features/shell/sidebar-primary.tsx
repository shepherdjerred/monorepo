import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  Brain,
  ChevronsUpDown,
  CircleDot,
  ExternalLink,
  Images,
  KeyRound,
  Loader2,
  Monitor,
  Plus,
  Search,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import {
  closeAnimatedPopover,
  useMenuKeyboardAndToggle,
} from "#src/features/shell/menu-hooks.tsx";
import type { HeartbeatLiveState } from "#src/features/shell/shell-actions-context.tsx";
import { UserAvatar } from "#src/features/shell/user-avatar.tsx";

function NavWarnBadge({
  count,
  title,
}: {
  readonly count: number;
  readonly title?: string;
}) {
  return count > 0 ? (
    <span
      className="iris-nav-badge iris-nav-badge-warn"
      data-iris-tooltip={title}
    >
      {count}
    </span>
  ) : null;
}

export function SessionActivityBadges({
  running,
  approvalCount,
}: {
  readonly running: boolean;
  readonly approvalCount: number;
}) {
  const word = approvalCount === 1 ? "approval" : "approvals";
  return (
    <>
      {running ? (
        <span
          className="iris-live-indicator"
          data-iris-tooltip="Iris is responding"
        >
          <Loader2 size={12} className="iris-live-spinner" aria-hidden="true" />
          <span className="visually-hidden">Iris is responding</span>
        </span>
      ) : null}
      {approvalCount > 0 ? (
        <span
          className="iris-nav-approval-badge"
          data-iris-tooltip={`${String(approvalCount)} pending ${word}`}
        >
          <ShieldAlert size={11} aria-hidden="true" />
          <span>{approvalCount}</span>
          <span className="visually-hidden">{` pending ${word}`}</span>
        </span>
      ) : null}
    </>
  );
}

export function SidebarPrimaryNav({
  activeSessionId,
  homeSession,
  draftIds,
  pendingCount,
  heartbeatLive,
  onCloseSidebar,
  onOpenPalette,
  onOpenApprovals,
}: {
  readonly activeSessionId: string;
  readonly homeSession: SessionMeta | undefined;
  readonly draftIds: ReadonlySet<string>;
  readonly pendingCount: number;
  readonly heartbeatLive: HeartbeatLiveState;
  readonly onCloseSidebar: () => void;
  readonly onOpenPalette: () => void;
  readonly onOpenApprovals: () => void;
}) {
  const isHomeRunning =
    homeSession !== undefined && homeSession.activeStreamId !== null;
  const heartbeatLabel =
    heartbeatLive.trigger === "manual"
      ? "Manual heartbeat check running…"
      : "Heartbeat check running…";
  return (
    <div className="iris-sidebar-primary">
      <Link
        to="/new"
        className="iris-sidebar-nav-btn"
        aria-current={activeSessionId === "new" ? "page" : undefined}
        onClick={onCloseSidebar}
      >
        <Plus size={15} aria-hidden="true" />
        <span>New chat</span>
      </Link>
      <button
        type="button"
        className="iris-sidebar-nav-btn"
        data-iris-tooltip="Search chats, messages, and tags (⌘K)"
        onClick={() => {
          onCloseSidebar();
          onOpenPalette();
        }}
      >
        <Search size={15} aria-hidden="true" />
        <span className="iris-nav-title">Search chats</span>
        <kbd className="iris-kbd iris-sidebar-kbd">⌘K</kbd>
      </button>
      <Link
        to="/"
        className="iris-sidebar-nav-btn"
        aria-current={activeSessionId === "home" ? "page" : undefined}
        onClick={onCloseSidebar}
      >
        <CircleDot size={15} aria-hidden="true" />
        <span className="iris-nav-title">Home</span>
        <span className="iris-nav-indicators">
          {heartbeatLive.running ? (
            <span
              className="iris-hb-live-badge"
              role="status"
              data-iris-tooltip={heartbeatLabel}
            >
              <Activity
                size={12}
                className="iris-hb-pulse"
                aria-hidden="true"
              />
              <span className="visually-hidden">{heartbeatLabel}</span>
            </span>
          ) : null}
          <SessionActivityBadges
            running={isHomeRunning}
            approvalCount={homeSession?.pendingApprovalCount ?? 0}
          />
          {draftIds.has("home") ? (
            <span className="iris-pill">Draft</span>
          ) : null}
          <NavWarnBadge count={homeSession?.unreadCount ?? 0} />
        </span>
      </Link>
      <button
        type="button"
        className="iris-sidebar-nav-btn iris-sidebar-approvals-btn"
        data-pending={pendingCount > 0 ? "true" : "false"}
        data-iris-tooltip="Global approvals & guardrails across all chats"
        onClick={() => {
          onCloseSidebar();
          onOpenApprovals();
        }}
      >
        <ShieldAlert size={15} aria-hidden="true" />
        <span className="iris-nav-title">Approvals</span>
        <NavWarnBadge
          count={pendingCount}
          title={`${String(pendingCount)} global pending`}
        />
      </button>
    </div>
  );
}

function positionAboveTrigger(trigger: HTMLElement, pop: HTMLElement): void {
  const r = trigger.getBoundingClientRect();
  const w = Math.max(220, Math.min(r.width, window.innerWidth - 20));
  const left = Math.max(10, Math.min(r.left, window.innerWidth - w - 10));
  const bottom = Math.max(12, window.innerHeight - r.top + 8);
  Object.assign(pop.style, {
    left: `${String(Math.round(left))}px`,
    bottom: `${String(Math.round(bottom))}px`,
    top: "auto",
    width: `${String(Math.round(w))}px`,
  });
}

export type SidebarFooterProps = {
  readonly activeSessionId: string;
  readonly pendingCount: number;
  readonly macosPromptCount: number;
  readonly hasKvm: boolean;
  readonly vaultUrl: string | null;
  readonly vaultItemCount: number | null;
  readonly onCloseSidebar: () => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenKvm: () => void;
  readonly onOpenSettings: () => void;
};

export function SidebarWorkspaceFooter(props: SidebarFooterProps) {
  const menuId = `iris-workspace-menu-${useId()}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const [open, setOpen] = useState(false);

  useMenuKeyboardAndToggle({
    popoverRef,
    groupRef,
    enterOnOpenRef,
    onOpenChange: setOpen,
  });

  const safeVaultHref = safeHttpsUrl(props.vaultUrl);
  const urgentCount = props.pendingCount + props.macosPromptCount;

  const toggleMenu = () => {
    const trigger = triggerRef.current;
    const popover = popoverRef.current;
    if (trigger === null || popover === null) return;
    if (popover.matches(":popover-open")) {
      closeAnimatedPopover(popover);
      return;
    }
    positionAboveTrigger(trigger, popover);
    enterOnOpenRef.current = true;
    popover.showPopover();
  };

  const run = (fn?: () => void) => () => {
    closeAnimatedPopover(popoverRef.current);
    props.onCloseSidebar();
    fn?.();
  };
  const groupAttrs: Record<string, string> = { focusgroup: "menu nomemory" };
  const currentFor = (id: string) =>
    props.activeSessionId === id ? "page" : undefined;

  return (
    <footer className="iris-sidebar-footer">
      <button
        ref={triggerRef}
        type="button"
        className="iris-workspace-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={toggleMenu}
      >
        <UserAvatar size={26} />
        <span className="iris-workspace-trigger-copy">
          <span className="iris-nav-title">Jerred</span>
          <span className="iris-workspace-trigger-sub">
            Workspace &amp; settings
          </span>
        </span>
        <NavWarnBadge
          count={urgentCount}
          title={`${String(urgentCount)} pending`}
        />
        <ChevronsUpDown
          size={14}
          aria-hidden="true"
          className="iris-workspace-trigger-chevron"
        />
      </button>

      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className="iris-menu-pop iris-workspace-menu-pop"
      >
        <div
          ref={groupRef}
          className="iris-menu-list"
          aria-label="Workspace and settings"
          {...groupAttrs}
        >
          <Link
            to="/library"
            className="iris-menu-item"
            aria-current={currentFor("library")}
            onClick={run()}
          >
            <Images size={15} aria-hidden="true" />
            <span>Library</span>
          </Link>
          <Link
            to="/brain"
            className="iris-menu-item"
            aria-current={currentFor("brain")}
            onClick={run()}
          >
            <Brain size={15} aria-hidden="true" />
            <span>Agent Brain</span>
          </Link>
          <button
            type="button"
            className="iris-menu-item"
            onClick={run(props.onOpenApprovals)}
          >
            <ShieldAlert size={15} aria-hidden="true" />
            <span>Approvals</span>
            <NavWarnBadge count={props.pendingCount} />
          </button>
          {safeVaultHref === null ? null : (
            <a
              href={safeVaultHref}
              target="_blank"
              rel="noopener noreferrer"
              className="iris-menu-item"
              onClick={() => {
                closeAnimatedPopover(popoverRef.current);
              }}
            >
              <KeyRound size={15} aria-hidden="true" />
              <span>Iris Vault</span>
              <span className="iris-nav-badge">
                {props.vaultItemCount === null ? (
                  <ExternalLink size={12} aria-hidden="true" />
                ) : (
                  String(props.vaultItemCount)
                )}
              </span>
            </a>
          )}
          {props.hasKvm ? (
            <button
              type="button"
              className="iris-menu-item"
              onClick={run(props.onOpenKvm)}
            >
              <Monitor size={15} aria-hidden="true" />
              <span>Jobs Desktop</span>
              <NavWarnBadge count={props.macosPromptCount} />
            </button>
          ) : null}
          <hr aria-hidden="true" className="iris-menu-sep" />
          <button
            type="button"
            className="iris-menu-item"
            onClick={run(props.onOpenSettings)}
          >
            <Settings size={15} aria-hidden="true" />
            <span>Settings</span>
          </button>
        </div>
      </div>
    </footer>
  );
}
