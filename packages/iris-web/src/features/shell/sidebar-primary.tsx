import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { Link } from "@tanstack/react-router";
import {
  Brain,
  ChevronsUpDown,
  CircleDot,
  ExternalLink,
  Images,
  KeyRound,
  Monitor,
  Plus,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { safeHttpsUrl } from "#src/features/approvals/vault-links.ts";
import {
  closeAnimatedPopover,
  useMenuKeyboardAndToggle,
} from "#src/features/shell/menu-hooks.tsx";
import {
  clampSidebarWidth,
  resolveSidebarResizeKey,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "#src/features/shell/use-shell-queries.ts";
import { UserAvatar } from "#src/features/shell/user-avatar.tsx";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

function NavWarnBadge({
  count,
  title,
}: {
  readonly count: number;
  readonly title?: string;
}) {
  return count > 0 ? (
    <span className="iris-nav-badge iris-nav-badge-warn" title={title}>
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
        <span className="iris-live-dot" title="Iris is responding">
          <span className="visually-hidden">Iris is responding</span>
        </span>
      ) : null}
      {approvalCount > 0 ? (
        <span
          className="iris-nav-approval-badge"
          title={`${String(approvalCount)} pending ${word}`}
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
  onCloseSidebar,
}: {
  readonly activeSessionId: string;
  readonly homeSession: SessionMeta | undefined;
  readonly draftIds: ReadonlySet<string>;
  readonly onCloseSidebar: () => void;
}) {
  const isHomeRunning =
    homeSession !== undefined && homeSession.activeStreamId !== null;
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
      <Link
        to="/"
        className="iris-sidebar-nav-btn"
        aria-current={activeSessionId === "home" ? "page" : undefined}
        onClick={onCloseSidebar}
      >
        <CircleDot size={15} aria-hidden="true" />
        <span className="iris-nav-title">Home</span>
        <span className="iris-nav-indicators">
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

export type SidebarResizeProps = {
  readonly sidebarWidth: number;
  readonly onResizeSidebarWidth: (width: number, persist: boolean) => void;
  readonly onResetSidebarWidth: () => void;
  readonly onResizeStateChange: (resizing: boolean) => void;
};

export function SidebarResizeHandle({
  sidebarWidth,
  onResizeSidebarWidth,
  onResetSidebarWidth,
  onResizeStateChange,
}: SidebarResizeProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    readonly startX: number;
    readonly startWidth: number;
    currentWidth: number;
  } | null>(null);
  const stateChangeRef = useLatestRef(onResizeStateChange);

  useEffect(
    () => () => {
      if (dragRef.current !== null) {
        dragRef.current = null;
        stateChangeRef.current(false);
      }
    },
    [stateChangeRef],
  );

  const finishDrag = () => {
    const drag = dragRef.current;
    if (drag === null) return;
    dragRef.current = null;
    onResizeSidebarWidth(drag.currentWidth, true);
    setDragging(false);
    onResizeStateChange(false);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar. Drag or use Left and Right arrow keys. Double-click to reset."
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuenow={sidebarWidth}
      tabIndex={0}
      className="iris-sidebar-resize-handle"
      data-dragging={dragging ? "true" : "false"}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragRef.current = {
          startX: e.clientX,
          startWidth: sidebarWidth,
          currentWidth: sidebarWidth,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        onResizeStateChange(true);
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (drag === null || !e.currentTarget.hasPointerCapture(e.pointerId))
          return;
        drag.currentWidth = clampSidebarWidth(
          drag.startWidth + (e.clientX - drag.startX),
        );
        onResizeSidebarWidth(drag.currentWidth, false);
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
        finishDrag();
      }}
      onLostPointerCapture={finishDrag}
      onDoubleClick={onResetSidebarWidth}
      onKeyDown={(e) => {
        const target = resolveSidebarResizeKey(e.key, sidebarWidth, e.shiftKey);
        if (target === null) return;
        e.preventDefault();
        if (target === "reset") onResetSidebarWidth();
        else onResizeSidebarWidth(target, true);
      }}
    />
  );
}
