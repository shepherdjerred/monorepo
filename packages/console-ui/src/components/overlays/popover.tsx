import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { ReactElement, ReactNode, RefObject } from "react";
import { leavingPopup } from "@shepherdjerred/console-ui/components/overlays/leaving-popup.tsx";

/**
 * Why the panel is opening or closing (`reason`, e.g. `"escape-key"`);
 * `cancel()` keeps it as it is, e.g. so Escape steps back inside the panel.
 */
export type PopoverOpenChangeDetails = PopoverPrimitive.Root.ChangeEventDetails;

/**
 * Where the panel opens: from its own `trigger` button, or at an `anchor`
 * the app opened it from (a row, a menu item, a shortcut's target) with a
 * controlled `open`.
 */
type PopoverPlacement =
  | {
      /** The button that opens the panel, e.g. `<Button>Display</Button>`. */
      readonly trigger: ReactElement;
      readonly anchor?: never;
    }
  | {
      readonly trigger?: never;
      /**
       * The element the panel opens at, with no trigger of its own. Focus
       * returns to it on closing while it is still in the document.
       */
      readonly anchor: Element;
    };

export type PopoverProps = PopoverPlacement & {
  /** A 13px heading at the top of the panel; it also names the panel. */
  readonly title?: ReactNode;
  /** Names the panel when it has no `title`. */
  readonly label?: string;
  readonly children: ReactNode;
  readonly open?: boolean;
  readonly onOpenChange?: (
    open: boolean,
    details: PopoverOpenChangeDetails,
  ) => void;
  /** Fires once the panel has finished opening, or fading out. */
  readonly onOpenChangeComplete?: (open: boolean) => void;
  /**
   * The element that takes focus on opening, e.g. a search line. By default
   * the first tabbable element does, or the panel itself after a touch.
   */
  readonly initialFocus?: RefObject<HTMLElement | null>;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  /** Traps focus inside the popover and keeps Base UI focus guards out of axe checks. */
  readonly modal?: boolean | "trap-focus";
  /**
   * `sm` 240px, `md` 320px (default), `lg` 400px, `xl` 500px (a date's
   * choices beside its month); never wider than the screen.
   */
  readonly size?: "sm" | "md" | "lg" | "xl";
};

/**
 * Where focus goes when a popup opened at `anchor` closes: back to the
 * anchor while it is still in the document, otherwise where it already is
 * (a row the anchor belonged to may have re-rendered away).
 */
export function anchorFinalFocus(anchor: Element): () => HTMLElement | true {
  return () =>
    anchor instanceof HTMLElement && anchor.isConnected ? anchor : true;
}

/**
 * An anchored panel for a few controls: filters, display options, a date.
 * It has no arrow; it closes on Escape or a click outside and returns focus
 * to its trigger. For commands use `Menu`; for a task use `Dialog`.
 */
export function Popover({
  trigger,
  anchor,
  title,
  label,
  children,
  open,
  onOpenChange,
  onOpenChangeComplete,
  side = "bottom",
  align = "start",
  modal,
  size = "md",
  initialFocus,
}: PopoverProps): React.JSX.Element {
  return (
    <PopoverPrimitive.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
      {...(onOpenChangeComplete === undefined ? {} : { onOpenChangeComplete })}
      {...(modal === undefined ? {} : { modal })}
    >
      {trigger === undefined ? null : (
        <PopoverPrimitive.Trigger render={trigger} />
      )}
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          className="ui-menu-positioner"
          side={side}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          {...(anchor === undefined ? {} : { anchor })}
        >
          <PopoverPrimitive.Popup
            className="ui-popover"
            data-size={size}
            render={leavingPopup}
            {...(initialFocus === undefined ? {} : { initialFocus })}
            {...(anchor === undefined
              ? {}
              : { finalFocus: anchorFinalFocus(anchor) })}
            {...(title === undefined && label !== undefined
              ? { "aria-label": label }
              : {})}
          >
            {title === undefined ? null : (
              <PopoverPrimitive.Title className="ui-popover-title">
                {title}
              </PopoverPrimitive.Title>
            )}
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

/** Closes the surrounding `Popover`; pass the button as `render`. */
export const PopoverClose = PopoverPrimitive.Close;
