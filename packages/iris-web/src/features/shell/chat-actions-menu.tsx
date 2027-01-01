import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import {
  Archive,
  ArchiveRestore,
  Pencil,
  Pin,
  PinOff,
  Tag,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  closeAnimatedPopover,
  useMenuKeyboardAndToggle,
} from "#src/features/shell/menu-hooks.tsx";
import { runScopedViewTransition } from "#src/sync/view-transitions.ts";

export type ChatActionHandlers = {
  readonly onRenameChat: (session: SessionMeta) => void;
  readonly onEditTags: (session: SessionMeta) => void;
  readonly onTogglePinChat: (session: SessionMeta) => void;
  readonly onToggleArchiveChat: (session: SessionMeta) => void;
  readonly onDeleteChat: (session: SessionMeta) => void;
};

export function useScopedChatActions(
  navRef: RefObject<HTMLElement | null>,
  raw: ChatActionHandlers,
  onSheetAction: (closeDrawer: boolean) => void,
) {
  const runScoped = useCallback(
    (fn: (s: SessionMeta) => void, s: SessionMeta) => {
      runScopedViewTransition(navRef.current, () => {
        fn(s);
      });
    },
    [navRef],
  );
  const runSheet = (
    fn: (s: SessionMeta) => void,
    s: SessionMeta,
    close: boolean,
  ) => {
    onSheetAction(close);
    if (close) fn(s);
    else runScoped(fn, s);
  };
  return {
    actions: {
      onRenameChat: raw.onRenameChat,
      onEditTags: raw.onEditTags,
      onTogglePinChat: (s: SessionMeta) => {
        runScoped(raw.onTogglePinChat, s);
      },
      onToggleArchiveChat: (s: SessionMeta) => {
        runScoped(raw.onToggleArchiveChat, s);
      },
      onDeleteChat: raw.onDeleteChat,
    },
    sheetChatActions: {
      onRenameChat: (s: SessionMeta) => {
        runSheet(raw.onRenameChat, s, true);
      },
      onEditTags: (s: SessionMeta) => {
        runSheet(raw.onEditTags, s, true);
      },
      onTogglePinChat: (s: SessionMeta) => {
        runSheet(raw.onTogglePinChat, s, false);
      },
      onToggleArchiveChat: (s: SessionMeta) => {
        runSheet(raw.onToggleArchiveChat, s, false);
      },
      onDeleteChat: (s: SessionMeta) => {
        runSheet(raw.onDeleteChat, s, true);
      },
    },
  };
}

function positionContextMenu(
  anchor: HTMLSpanElement,
  popover: HTMLDivElement,
  x: number,
  y: number,
): void {
  if (CSS.supports("anchor-name: --a")) {
    anchor.style.left = `${String(Math.round(x))}px`;
    anchor.style.top = `${String(Math.round(y))}px`;
    return;
  }
  const w = popover.offsetWidth || 184;
  const h = popover.offsetHeight || 168;
  const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8));
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8));
  popover.style.left = `${String(Math.round(left))}px`;
  popover.style.top = `${String(Math.round(top))}px`;
}

function showPopoverAtAnchor(
  popover: HTMLDivElement,
  anchor: HTMLSpanElement,
): void {
  const showFn: unknown = Reflect.get(popover, "showPopover");
  if (typeof showFn !== "function") return;
  try {
    Reflect.apply(showFn, popover, [{ source: anchor }]);
  } catch {
    Reflect.apply(showFn, popover, []);
  }
}

function ContextMenuItems({
  renderMenuItems,
  runAction,
}: {
  readonly renderMenuItems: (runAction: (fn: () => void) => void) => ReactNode;
  readonly runAction: (fn: () => void) => void;
}) {
  return renderMenuItems(runAction);
}

function ContextMenuSurface({
  as,
  className,
  ariaLabel,
  children,
  renderMenuItems,
}: {
  readonly as: "li" | "div";
  readonly className: string;
  readonly ariaLabel: string;
  readonly children: ReactNode;
  readonly renderMenuItems: (runAction: (fn: () => void) => void) => ReactNode;
}) {
  const reactId = useId();
  const menuId = `iris-ctx-menu-${reactId}`;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const pointerDownRightRef = useRef(false);
  const lastContextMenuAtRef = useRef(0);
  const [open, setOpen] = useState(false);

  useMenuKeyboardAndToggle({
    popoverRef,
    groupRef,
    enterOnOpenRef,
    onOpenChange: setOpen,
  });

  const openAt = (x: number, y: number) => {
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (anchor === null || popover === null) return;
    if (popover.matches(":popover-open")) {
      popover.hidePopover();
    }
    positionContextMenu(anchor, popover, x, y);
    enterOnOpenRef.current = true;
    showPopoverAtAnchor(popover, anchor);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    pointerDownRightRef.current = event.button === 2 || event.ctrlKey;
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLElement>) => {
    const isRight =
      event.button === 2 ||
      (event.ctrlKey && Date.now() - lastContextMenuAtRef.current < 500);
    pointerDownRightRef.current = false;
    if (!isRight) return;
    openAt(event.clientX, event.clientY);
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    lastContextMenuAtRef.current = Date.now();
    if (pointerDownRightRef.current) return;
    if (event.clientX === 0 && event.clientY === 0) {
      const rect = event.currentTarget.getBoundingClientRect();
      openAt(rect.left + Math.min(24, rect.width / 2), rect.bottom);
    } else {
      openAt(event.clientX, event.clientY);
    }
  };

  const runAction = useCallback((fn: () => void) => {
    closeAnimatedPopover(popoverRef.current);
    fn();
  }, []);

  const groupAttrs: Record<string, string> = {
    focusgroup: "menu nomemory",
  };

  const content = (
    <>
      <span ref={anchorRef} className="iris-menu-anchor" aria-hidden="true" />
      {children}
      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className="iris-menu-pop"
      >
        <div
          ref={groupRef}
          className="iris-menu-list"
          aria-label={ariaLabel}
          {...groupAttrs}
        >
          <ContextMenuItems
            renderMenuItems={renderMenuItems}
            runAction={runAction}
          />
        </div>
      </div>
    </>
  );

  const regionProps = {
    className,
    "data-context-open": open ? "true" : "false",
    onPointerDown: handlePointerDown,
    onPointerUp: handlePointerUp,
    onContextMenu: handleContextMenu,
  };

  return as === "li" ? (
    <li {...regionProps}>{content}</li>
  ) : (
    <div {...regionProps}>{content}</div>
  );
}

export function ChatContextMenuRegion({
  as,
  className,
  session,
  children,
  onRenameChat,
  onEditTags,
  onTogglePinChat,
  onToggleArchiveChat,
  onDeleteChat,
}: ChatActionHandlers & {
  readonly as: "li" | "div";
  readonly className: string;
  readonly session: SessionMeta;
  readonly children: ReactNode;
}) {
  const isArchived = session.archivedAt !== null;
  return (
    <ContextMenuSurface
      as={as}
      className={className}
      ariaLabel={`Chat actions for ${session.title}`}
      renderMenuItems={(runAction) => (
        <>
          <button
            type="button"
            className="iris-menu-item"
            onClick={() => {
              runAction(() => {
                onRenameChat(session);
              });
            }}
          >
            <Pencil size={14} aria-hidden="true" />
            <span>Rename</span>
          </button>

          <button
            type="button"
            className="iris-menu-item"
            onClick={() => {
              runAction(() => {
                onEditTags(session);
              });
            }}
          >
            <Tag size={14} aria-hidden="true" />
            <span>Tags…</span>
          </button>

          {isArchived ? null : (
            <button
              type="button"
              className="iris-menu-item"
              onClick={() => {
                runAction(() => {
                  onTogglePinChat(session);
                });
              }}
            >
              {session.pinned ? (
                <PinOff size={14} aria-hidden="true" />
              ) : (
                <Pin size={14} aria-hidden="true" />
              )}
              <span>{session.pinned ? "Unpin" : "Pin"}</span>
            </button>
          )}

          <button
            type="button"
            className="iris-menu-item"
            onClick={() => {
              runAction(() => {
                onToggleArchiveChat(session);
              });
            }}
          >
            {isArchived ? (
              <ArchiveRestore size={14} aria-hidden="true" />
            ) : (
              <Archive size={14} aria-hidden="true" />
            )}
            <span>{isArchived ? "Unarchive" : "Archive"}</span>
          </button>

          <hr aria-hidden="true" className="iris-menu-sep" />

          <button
            type="button"
            className="iris-menu-item iris-menu-item-danger"
            onClick={() => {
              runAction(() => {
                onDeleteChat(session);
              });
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Delete…</span>
          </button>
        </>
      )}
    >
      {children}
    </ContextMenuSurface>
  );
}
