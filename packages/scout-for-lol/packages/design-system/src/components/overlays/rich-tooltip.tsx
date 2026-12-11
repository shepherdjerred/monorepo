import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Slot } from "@radix-ui/react-slot";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";
import { createLayerController } from "#src/components/overlays/hover-layer-controller.ts";
import {
  useTriggerAria,
  useTriggerListeners,
  type TriggerRules,
} from "#src/components/overlays/rich-tooltip-external.ts";
import {
  LayerContext,
  SheetContext,
  type RichTooltipProps as TooltipProps,
} from "#src/components/overlays/rich-tooltip-context.ts";
import {
  RichTooltipSheet,
  RichTooltipSheetPart,
} from "#src/components/overlays/rich-tooltip-sheet.tsx";
import { cn } from "#src/lib/cn.ts";
import { useMediaQuery } from "#src/lib/use-media-query.ts";

/** Below this width there is no hover, and a tap opens a bottom sheet. */
export const RICH_TOOLTIP_PHONE_QUERY = "(max-width: 639.98px)";

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Offset of a child layer from its parent's edge; negative overlaps it. */
const CHILD_SIDE_OFFSET = -12;

/**
 * A layered tooltip. Hovering the trigger opens the layer after a short delay,
 * focusing it opens the layer at once, and the layer stays open while the
 * pointer or focus is in it or in a layer it opened. A `RichTooltip` placed
 * inside another one's `content` is a part: its layer opens beside its
 * parent's. Escape closes the top layer only.
 *
 * Keyboard: a focused trigger shows its layer; Enter, Space (on a button) or
 * the right arrow moves focus into it, and Escape returns to the trigger.
 *
 * Under 640px wide a tap opens the content in a bottom sheet instead, and a
 * tapped part replaces the sheet's content with a back control.
 */
export function RichTooltip(props: TooltipProps) {
  const sheet = useContext(SheetContext);
  const phone = useMediaQuery(RICH_TOOLTIP_PHONE_QUERY);
  if (sheet !== undefined) {
    if (props.children === undefined) {
      throw new Error(`The part ${props.label} needs a trigger element`);
    }
    return (
      <RichTooltipSheetPart
        content={props.content}
        label={props.label}
        push={sheet.push}
      >
        {props.children}
      </RichTooltipSheetPart>
    );
  }
  const presentation = props.presentation ?? "auto";
  return presentation === "sheet" || (presentation === "auto" && phone) ? (
    <RichTooltipSheet {...props} />
  ) : (
    <RichTooltipPopover {...props} />
  );
}

/** The soft panel a tooltip body sits in, for showing one in place. */
export function RichTooltipPanel({
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("scout-tooltip scout-tooltip--static", className)}
      {...props}
    />
  );
}

function focusLayer(content: HTMLElement | null): void {
  if (content === null) return;
  (content.querySelector<HTMLElement>(TABBABLE) ?? content).focus();
}

function RichTooltipPopover(props: TooltipProps) {
  const {
    children,
    triggerElement,
    content,
    label,
    defaultOpen = false,
    onIntent,
  } = props;
  const parent = useContext(LayerContext);
  const id = useId();
  const contentId = `${id}-layer`;
  const [open, setOpen] = useState(defaultOpen);
  const [anchorRevision, setAnchorRevision] = useState(0);

  const triggerRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pointerTypeRef = useRef("mouse");
  const enterOnOpenRef = useRef(false);
  const returnFocusRef = useRef(false);
  const suppressFocusRef = useRef(false);
  const cancelIntentRef = useRef<(() => void) | undefined>(undefined);

  // The controller outlives renders but its callbacks must see current props.
  const latest = useRef({ onIntent, parent });
  useEffect(() => {
    latest.current = { onIntent, parent };
  });

  const [controller] = useState(() =>
    createLayerController({
      initialOpen: defaultOpen,
      onOpenChange: setOpen,
      onEngagedChange: (engaged) => {
        latest.current.parent?.childEngaged(id, engaged);
        if (engaged) {
          cancelIntentRef.current = latest.current.onIntent?.();
        } else {
          cancelIntentRef.current?.();
          cancelIntentRef.current = undefined;
        }
      },
      timers: {
        setTimeout: (callback, milliseconds) =>
          globalThis.setTimeout(callback, milliseconds),
        clearTimeout: (handle) => {
          globalThis.clearTimeout(handle);
        },
      },
    }),
  );
  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const layer = useMemo(
    () => ({
      contentElement: () => contentRef.current,
      childEngaged: (childId: string, engaged: boolean) => {
        controller.childEngaged(childId, engaged);
      },
    }),
    [controller],
  );

  // The virtual anchor spans the parent's width but has the part's vertical
  // position. Floating UI observes the part, so also refresh the anchor when
  // the parent changes size. Schedule outside the observer delivery cycle.
  useEffect(() => {
    const parentElement = parent?.contentElement();
    if (!open || parentElement == null) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setAnchorRevision((value) => value + 1);
      });
    });
    observer.observe(parentElement);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open, parent]);

  // A child layer sits beside its parent's edge, level with the part that
  // opened it; a top-level layer sits under its trigger.
  const anchorRef = useMemo(
    () => ({
      current: {
        revision: anchorRevision,
        getBoundingClientRect: (): DOMRect => {
          const trigger =
            triggerRef.current?.getBoundingClientRect() ?? new DOMRect();
          const parentElement = parent?.contentElement();
          if (parentElement === null || parentElement === undefined) {
            return trigger;
          }
          const edge = parentElement.getBoundingClientRect();
          return new DOMRect(
            edge.left,
            trigger.top,
            edge.width,
            trigger.height,
          );
        },
        get contextElement(): Element | undefined {
          return triggerRef.current ?? undefined;
        },
      },
    }),
    [parent, anchorRevision],
  );

  const enterLayer = useCallback(() => {
    if (controller.isOpen()) {
      focusLayer(contentRef.current);
      return;
    }
    enterOnOpenRef.current = true;
    controller.open();
  }, [controller]);

  const isTrigger = (target: EventTarget): boolean =>
    target instanceof Node && triggerRef.current?.contains(target) === true;

  // The trigger's rules, in terms both React's and the DOM's events satisfy, so
  // a rendered trigger and a page-rendered one behave identically.
  const rules = useMemo<TriggerRules>(
    () => ({
      pointerEnter: (event) => {
        if (event.pointerType !== "touch") controller.pointerTrigger(true);
      },
      pointerLeave: (event) => {
        if (event.pointerType !== "touch") controller.pointerTrigger(false);
      },
      pointerDown: (event) => {
        pointerTypeRef.current = event.pointerType;
      },
      click: (event) => {
        // No hover on touch: the first tap shows the layer and pins it
        // open, the second follows the link.
        if (pointerTypeRef.current === "touch" && !controller.isOpen()) {
          event.preventDefault();
          controller.pin();
        }
      },
      focus: (element) => {
        if (suppressFocusRef.current) {
          suppressFocusRef.current = false;
          return;
        }
        if (element.matches(":focus-visible")) {
          controller.focusTrigger(true);
        }
      },
      blur: () => {
        controller.focusTrigger(false);
      },
      keyDown: (event, element) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Tab" && controller.isOpen()) {
          // Tab leaves the trigger rather than stepping into its portaled layer
          // (Enter, Space or ArrowRight enter the layer). Mark the closing
          // content inert synchronously so the browser's Tab target lookup
          // skips it even when this trigger is the last focusable element.
          if (contentRef.current !== null) {
            contentRef.current.inert = true;
          }
          controller.close();
          return;
        }
        const isLink = element instanceof HTMLAnchorElement;
        const enters =
          event.key === "ArrowRight" ||
          (!isLink && (event.key === "Enter" || event.key === " "));
        if (!enters) return;
        event.preventDefault();
        enterLayer();
      },
    }),
    [controller, enterLayer],
  );

  useTriggerListeners(triggerElement, triggerRef, rules);
  useTriggerAria(triggerElement, { open, contentId });

  return (
    <LayerContext.Provider value={layer}>
      <PopoverPrimitive.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) controller.close();
        }}
      >
        <PopoverPrimitive.Anchor virtualRef={anchorRef} />
        {children === undefined ? null : (
          <Slot
            ref={triggerRef}
            aria-haspopup="dialog"
            aria-expanded={open}
            data-open={open ? "" : undefined}
            aria-controls={open ? contentId : undefined}
            onPointerEnter={(event: React.PointerEvent) => {
              rules.pointerEnter(event);
            }}
            onPointerLeave={(event: React.PointerEvent) => {
              rules.pointerLeave(event);
            }}
            onPointerDown={(event: React.PointerEvent) => {
              rules.pointerDown(event);
            }}
            onClick={(event: React.MouseEvent) => {
              rules.click(event);
            }}
            onFocus={(event: React.FocusEvent<HTMLElement>) => {
              rules.focus(event.currentTarget);
            }}
            onBlur={() => {
              rules.blur();
            }}
            onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
              rules.keyDown(event, event.currentTarget);
            }}
          >
            {children}
          </Slot>
        )}
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            ref={contentRef}
            id={contentId}
            aria-label={label}
            side={parent === undefined ? "bottom" : "right"}
            align="start"
            sideOffset={parent === undefined ? 10 : CHILD_SIDE_OFFSET}
            collisionPadding={12}
            // Observe the trigger and parent instead of recomputing every frame.
            updatePositionStrategy="optimized"
            className="scout-tooltip"
            onOpenAutoFocus={(event) => {
              if (enterOnOpenRef.current) {
                enterOnOpenRef.current = false;
                return;
              }
              // A layer opened by hover or by focus on its trigger leaves
              // focus where it is.
              event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!returnFocusRef.current) return;
              returnFocusRef.current = false;
              suppressFocusRef.current = true;
              triggerRef.current?.focus();
            }}
            onEscapeKeyDown={() => {
              returnFocusRef.current =
                contentRef.current?.contains(document.activeElement) === true;
            }}
            onInteractOutside={(event) => {
              // The trigger is outside the content but not outside the layer.
              if (event.target !== null && isTrigger(event.target)) {
                event.preventDefault();
              }
            }}
            onPointerEnter={() => {
              controller.pointerContent(true);
            }}
            onPointerLeave={() => {
              controller.pointerContent(false);
            }}
            onFocus={() => {
              controller.focusContent(true);
            }}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (
                !(next instanceof Node) ||
                !event.currentTarget.contains(next)
              ) {
                controller.focusContent(false);
              }
            }}
          >
            {content}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </LayerContext.Provider>
  );
}
