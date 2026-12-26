import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import {
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { MenuPopupFrame } from "@shepherdjerred/console-ui/components/overlays/menu.tsx";

/** What opened the menu, for one menu shared by many rows. */
export type ContextMenuOpenDetails = {
  /** The `targets` element it opened on; null without `targets` or on close. */
  readonly target: Element | null;
  /** Opened by a long press on a touch screen. */
  readonly touch: boolean;
};

export type ContextMenuProps = {
  /** Names the menu, e.g. "Actions for AI-12". */
  readonly label: string;
  /** The menu's items: `MenuItem`, `Submenu`, `MenuCheckboxItem`, … */
  readonly menu: ReactNode;
  /** The target that right-click, long press or Shift+F10 opens it on. */
  readonly children: ReactNode;
  /** The target element to render instead of a `div`, e.g. `<tr />`. */
  readonly render?: ReactElement;
  readonly className?: string;
  /** Controlled open state; omit to let the target open it. */
  readonly open?: boolean;
  readonly onOpenChange?: (
    open: boolean,
    details: ContextMenuOpenDetails,
  ) => void;
  /**
   * A selector for the rows of a list that share one menu, e.g.
   * `"[data-row-id]"`. Only those open it (the rest of the target keeps the
   * browser's menu), and `onOpenChange` names the row it opened on.
   */
  readonly targets?: string;
  /** Descendants that own their pointer gesture and must not open this menu. */
  readonly exclude?: string;
  readonly disabled?: boolean;
};

/** Whether a key press asks for the context menu: Shift+F10 or the Menu key. */
export function isContextMenuKey(
  event: Pick<KeyboardEvent, "key" | "shiftKey">,
): boolean {
  return (event.key === "F10" && event.shiftKey) || event.key === "ContextMenu";
}

/**
 * Opens the menu from the keyboard where the focused element is, rather
 * than where the browser's keyboard `contextmenu` event says (often the
 * corner of the page).
 */
function openFromKeyboard(event: KeyboardEvent<HTMLElement>): void {
  if (!isContextMenuKey(event)) return;
  event.preventDefault();
  const source =
    event.target instanceof HTMLElement ? event.target : event.currentTarget;
  const rect = source.getBoundingClientRect();
  source.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(16, rect.width / 2),
      clientY: rect.top + Math.min(rect.height, 28),
    }),
  );
}

/** How far the finger may drift between press and lift, in px. */
const RELEASE_SLOP = 12;

type Point = { readonly x: number; readonly y: number };

/**
 * Lifting the finger after a long press moves the emulated mouse to, and
 * clicks, the menu that just opened under it, at the point it was pressed.
 * Neither is a choice: the click would run an item, and the move would open
 * a submenu as if hovered. Until the next press or key, mouse input at that
 * point is stopped before the items see it.
 */
function useReleaseGuard(): {
  readonly arm: (point: Point | undefined) => void;
  readonly handlers: NonNullable<Parameters<typeof MenuPopupFrame>[0]["guard"]>;
} {
  const pressedAt = useRef<Point | undefined>(undefined);
  const stop = (event: MouseEvent): void => {
    const point = pressedAt.current;
    if (
      point !== undefined &&
      Math.hypot(event.clientX - point.x, event.clientY - point.y) <
        RELEASE_SLOP
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const disarm = (): void => {
    pressedAt.current = undefined;
  };
  return {
    arm: (point) => {
      pressedAt.current = point;
    },
    handlers: {
      onPointerDownCapture: disarm,
      onKeyDownCapture: disarm,
      onMouseMoveCapture: stop,
      onMouseDownCapture: stop,
      onMouseUpCapture: stop,
      onClickCapture: stop,
    },
  };
}

function matchTarget(
  target: EventTarget | null,
  selector: string | undefined,
): Element | null {
  return selector !== undefined && target instanceof Element
    ? target.closest(selector)
    : null;
}

/**
 * A menu on a target, opened at the pointer by right-click or long press,
 * or by Shift+F10 or the Menu key on the focused element. Its items are the
 * same as `Menu`'s. Away from the target the browser keeps its own menu.
 * With `targets`, one menu serves every row of a list.
 */
export function ContextMenu({
  label,
  menu,
  children,
  render,
  className,
  open,
  onOpenChange,
  targets,
  exclude,
  disabled = false,
}: ContextMenuProps): React.JSX.Element {
  const pressed = useRef<{ target: Element | null; point: Point }>(undefined);
  const guard = useReleaseGuard();
  const press = (event: MouseEvent | PointerEvent): Element | null => {
    const source = event.target;
    const excluded =
      exclude !== undefined &&
      source instanceof Element &&
      source.closest(exclude) !== null;
    const target = excluded ? null : matchTarget(source, targets);
    pressed.current = { target, point: { x: event.clientX, y: event.clientY } };
    return target;
  };
  return (
    <ContextMenuPrimitive.Root
      disabled={disabled}
      {...(open === undefined ? {} : { open })}
      onOpenChange={(next, details) => {
        const target = next ? (pressed.current?.target ?? null) : null;
        // A long press away from every row opens nothing.
        if (next && targets !== undefined && target === null) {
          details.cancel();
          return;
        }
        const touch = next && details.event.type === "touchstart";
        guard.arm(touch ? pressed.current?.point : undefined);
        onOpenChange?.(next, { target, touch });
      }}
    >
      <ContextMenuPrimitive.Trigger
        className={className}
        onKeyDown={openFromKeyboard}
        onPointerDownCapture={(event) => {
          press(event);
        }}
        onContextMenuCapture={(event) => {
          const row = press(event);
          // Away from a row the browser keeps its own menu.
          if (targets !== undefined && row === null) {
            event.stopPropagation();
          }
        }}
        {...(render === undefined ? {} : { render })}
      >
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Positioner
          className="ui-menu-positioner"
          collisionPadding={8}
        >
          <MenuPopupFrame label={label} guard={guard.handlers}>
            {menu}
          </MenuPopupFrame>
        </ContextMenuPrimitive.Positioner>
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}
