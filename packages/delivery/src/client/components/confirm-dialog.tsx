import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button, Dialog, DialogClose } from "@shepherdjerred/console-ui";

/** The route's h1 (`PageHeader`), where focus goes when its own place is gone. */
const PAGE_HEADING = "#main-heading";

/**
 * True when focus has already moved to another live control or status element
 * outside the confirm button and its modal dialog (for example a decision
 * outcome banner mounted after confirmation). Neither dialog close nor button
 * unmount should steal focus back from that element.
 */
function hasExternalFocus(
  active: Element | null,
  button: HTMLButtonElement | null,
): boolean {
  return (
    active !== null &&
    active !== document.body &&
    active !== document.documentElement &&
    active !== button &&
    active.closest('[role="dialog"]') === null
  );
}

/**
 * A button that asks before acting, in console-ui's modal `Dialog`: focus
 * moves to "Keep as is", Escape cancels, and focus returns to the button on
 * close. A closed dialog renders nothing, so a page may hold dozens.
 *
 * The button keeps that focus while its confirmed action is `pending`: it
 * reads as disabled and ignores a press, but is not disabled, because a
 * disabled element cannot hold focus and the browser would drop it to the
 * document. When the button leaves the page while focused, focus moves to
 * the page heading, the same place a navigation puts it, and an open question
 * leaves with it.
 */
export function ConfirmButton({
  label,
  title,
  children,
  confirmLabel,
  danger = false,
  disabled = false,
  pending = false,
  describedBy,
  name,
  check,
  onConfirm,
}: {
  label: string;
  /**
   * The button's accessible name where several share a label: it starts with
   * the visible label and adds what tells this one apart.
   */
  name?: string;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** The action is not available: the button can be neither pressed nor focused. */
  disabled?: boolean;
  /** The confirmed action is in flight: the button waits and stays focusable. */
  pending?: boolean;
  /** The id of text that tells this button apart from others with its label. */
  describedBy?: string;
  /**
   * Runs on the press, before the question opens; false keeps the dialog
   * closed, as when an input the action needs is missing and the check has
   * pointed at it.
   */
  check?: () => boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  // Focus is the button's from the press until a cancel hands it straight back;
  // a confirmed answer closes the dialog while the action may remove the button.
  const holdsFocus = useRef(false);
  const attach = useCallback((button: HTMLButtonElement | null) => {
    trigger.current = button;
    // A button that leaves the page takes its open question with it; focus it
    // held goes to the page heading rather than the document.
    return () => {
      if (button === null) return;
      const active = document.activeElement;
      if (
        active === button ||
        (holdsFocus.current && !hasExternalFocus(active, button))
      )
        document.querySelector<HTMLElement>(PAGE_HEADING)?.focus();
    };
  }, []);
  return (
    <>
      <Button
        ref={attach}
        type="button"
        variant={danger ? "danger" : "default"}
        disabled={disabled}
        aria-disabled={pending ? true : undefined}
        data-disabled={pending ? "" : undefined}
        aria-describedby={describedBy}
        aria-label={name}
        onClick={() => {
          if (pending || !(check?.() ?? true)) return;
          holdsFocus.current = true;
          setAsking(true);
        }}
      >
        {label}
      </Button>
      <Dialog
        open={asking}
        onOpenChange={(open) => {
          // Dismissing the question leaves focus on the button, as it was.
          if (!open) holdsFocus.current = false;
          setAsking(open);
        }}
        size="sm"
        title={title}
        finalFocus={() =>
          hasExternalFocus(document.activeElement, trigger.current)
            ? false
            : (trigger.current ?? true)
        }
        actions={
          <>
            <DialogClose
              render={<Button type="button" autoFocus />}
              data-autofocus=""
            >
              Keep as is
            </DialogClose>
            <Button
              type="button"
              variant={danger ? "danger" : "primary"}
              onClick={() => {
                setAsking(false);
                onConfirm();
              }}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <div className="dialog-body">{children}</div>
      </Dialog>
    </>
  );
}
