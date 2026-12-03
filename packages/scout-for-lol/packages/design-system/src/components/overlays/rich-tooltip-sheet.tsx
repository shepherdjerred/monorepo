import { Slot } from "@radix-ui/react-slot";
import { ChevronLeft } from "lucide-react";
import { useMemo, useRef, useState, type ReactElement } from "react";
import {
  BottomSheet,
  BottomSheetContent,
} from "#src/components/overlays/bottom-sheet.tsx";
import {
  isNativelyActivated,
  opensSheet,
  useTriggerAria,
  useTriggerListeners,
  type TriggerRules,
} from "#src/components/overlays/rich-tooltip-external.ts";
import {
  SheetContext,
  type RichTooltipProps,
  type SheetEntry,
} from "#src/components/overlays/rich-tooltip-context.ts";

/**
 * A part tapped inside a bottom sheet. There is no second layer on a phone:
 * the part's content replaces the sheet's.
 */
export function RichTooltipSheetPart(
  props: Pick<RichTooltipProps, "content" | "label"> & {
    children: ReactElement;
    push: (entry: SheetEntry) => void;
  },
) {
  const { content, label, push } = props;
  return (
    <Slot
      onClick={(event: React.MouseEvent) => {
        event.preventDefault();
        push({ label, content });
      }}
    >
      {props.children}
    </Slot>
  );
}

/** The top-level layer on a phone: a tap opens the content in a bottom sheet. */
export function RichTooltipSheet(props: RichTooltipProps) {
  const {
    children,
    triggerElement,
    content,
    label,
    defaultOpen = false,
  } = props;
  const [open, setOpen] = useState(defaultOpen);
  const [pushed, setPushed] = useState<SheetEntry[]>([]);
  const triggerRef = useRef<HTMLElement | null>(null);

  // A trigger only needs to open the sheet, so the hover and focus rules do
  // nothing here. A tap clicks; Enter or Space clicks a link or button, and
  // anything else page-rendered with a tabindex needs the key rule. Opening
  // the sheet moves focus into it, and Escape returns it to the trigger.
  const rules = useMemo<Partial<TriggerRules>>(
    () => ({
      click: (event) => {
        event.preventDefault();
        setOpen(true);
      },
      keyDown: (event, element) => {
        if (!opensSheet(event, isNativelyActivated(element))) return;
        event.preventDefault();
        setOpen(true);
      },
    }),
    [],
  );
  useTriggerListeners(triggerElement, triggerRef, rules);
  useTriggerAria(triggerElement, { open, contentId: undefined });

  const sheet = useMemo(
    () => ({
      push: (entry: SheetEntry) => {
        setPushed((current) => [...current, entry]);
      },
    }),
    [],
  );

  const trail: SheetEntry[] = [{ label, content }, ...pushed];
  const current = trail.at(-1);
  const previous = trail.at(-2);
  if (current === undefined) throw new Error("A sheet always has one entry");

  return (
    <>
      {children === undefined ? null : (
        <Slot
          ref={triggerRef}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-open={open ? "" : undefined}
          onClick={(event: React.MouseEvent) => {
            rules.click?.(event);
          }}
          onKeyDown={(event: React.KeyboardEvent<HTMLElement>) => {
            rules.keyDown?.(event, event.currentTarget);
          }}
        >
          {children}
        </Slot>
      )}
      <BottomSheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setPushed([]);
        }}
      >
        <BottomSheetContent
          title={<span className="scout-sr-only">{current.label}</span>}
          className="scout-rich-tooltip-sheet"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          <SheetContext.Provider value={sheet}>
            {previous === undefined ? null : (
              <button
                type="button"
                className="scout-rich-tooltip__back"
                onClick={() => {
                  setPushed((entries) => entries.slice(0, -1));
                }}
              >
                <ChevronLeft size={18} aria-hidden="true" />
                Back to {previous.label}
              </button>
            )}
            <div
              key={trail.length}
              className="scout-tooltip scout-tooltip--sheet"
            >
              {current.content}
            </div>
          </SheetContext.Provider>
        </BottomSheetContent>
      </BottomSheet>
    </>
  );
}
