import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { openStateProps } from "@shepherdjerred/console-ui/components/overlays/open-state.ts";
import { ICONS } from "@shepherdjerred/console-ui/icons.ts";

const CloseIcon = ICONS.close;

export type DialogProps = {
  readonly title: ReactNode;
  /** Muted sentence under the title, read as the dialog's description. */
  readonly description?: ReactNode;
  /**
   * Buttons at the bottom right, primary last. Wrap a cancel button in
   * `DialogClose` so it closes the dialog and returns focus. Omit them when
   * the body is a form that ends in its own `FormActions`, or has none.
   */
  readonly actions?: ReactNode;
  /**
   * `sm` 400px, `md` 520px (default), `lg` 720px; `xl` 1000px for a record
   * opened over its list, which fills the screen on a phone.
   */
  readonly size?: "sm" | "md" | "lg" | "xl";
  /** Controlled open state; omit both to let `trigger` open it. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /**
   * While set, the viewer cannot close the dialog: the title row's close
   * button is disabled, and Escape, an outside click and `DialogClose` do
   * nothing. The app can still close a controlled dialog through `open`.
   */
  readonly closeDisabled?: boolean;
  /** An element that opens the dialog, e.g. `<Button>Delete</Button>`. */
  readonly trigger?: ReactElement;
  /**
   * Where focus goes on close. By default the element focused when a
   * controlled dialog opened (the trigger handles itself); see Base UI's
   * `finalFocus`.
   */
  readonly finalFocus?: ComponentProps<
    typeof DialogPrimitive.Popup
  >["finalFocus"];
  readonly children?: ReactNode;
};

/**
 * Where a closing controlled dialog sends focus: back to the element that
 * had it when the dialog opened. Nowhere new when focus has meanwhile
 * moved to an element outside the dialog (the app or the user put it
 * there while the dialog faded out, and pulling it back would lose a key
 * press), or when nothing had focus (the page itself, not its first link).
 */
export function closingFocus(
  opener: Element | null,
  active: Element | null,
  popup: Element | null,
): HTMLElement | boolean {
  const body = active?.ownerDocument.body;
  const movedAway =
    active instanceof HTMLElement &&
    active !== body &&
    popup?.contains(active) !== true;
  if (movedAway || opener === body) return false;
  return opener instanceof HTMLElement && opener.isConnected ? opener : true;
}

/** Cancels every request to close; opening still reaches the caller. */
function refuseClose(onOpenChange: DialogProps["onOpenChange"]) {
  return (next: boolean, details: { cancel: () => void }): void => {
    if (next) onOpenChange?.(next);
    else details.cancel();
  };
}

/**
 * A modal dialog (Base UI): backdrop, a 15px title row with a close button,
 * the body, and actions. Focus is trapped while open and returns to the
 * trigger on close; a controlled dialog returns it to the element that
 * had focus when it opened (override with `finalFocus`). Native `<dialog class="ui-dialog">` markup with the same
 * `ui-dialog-*` parts looks the same.
 */
export function Dialog({
  title,
  description,
  actions,
  size = "md",
  open,
  onOpenChange,
  closeDisabled = false,
  trigger,
  finalFocus,
  children,
}: DialogProps): React.JSX.Element {
  const opener = useRef<Element | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  // Remember focus before Base UI moves it into the popup. Only a controlled
  // dialog needs this: with a trigger, Base UI returns focus to the trigger.
  useLayoutEffect(() => {
    if (open === true) opener.current = document.activeElement;
  }, [open]);
  return (
    <DialogPrimitive.Root
      {...openStateProps(open, onOpenChange)}
      {...(closeDisabled ? { onOpenChange: refuseClose(onOpenChange) } : {})}
    >
      {trigger === undefined ? null : (
        <DialogPrimitive.Trigger render={trigger} />
      )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="ui-backdrop" />
        <DialogPrimitive.Popup
          ref={popup}
          className="ui-dialog"
          data-size={size}
          finalFocus={
            finalFocus ??
            (() =>
              closingFocus(
                opener.current,
                document.activeElement,
                popup.current,
              ))
          }
        >
          <div className="ui-dialog-head">
            <DialogPrimitive.Title className="ui-dialog-title">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close
              className="ui-icon-btn"
              aria-label="Close"
              disabled={closeDisabled}
            >
              <CloseIcon aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>
          <div className="ui-dialog-body">
            {description === undefined ? null : (
              <DialogPrimitive.Description className="ui-dialog-description">
                {description}
              </DialogPrimitive.Description>
            )}
            {children}
          </div>
          {actions === undefined ? null : (
            <div className="ui-dialog-actions">{actions}</div>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Closes the surrounding `Dialog`; pass the button as `render`. */
export const DialogClose = DialogPrimitive.Close;
