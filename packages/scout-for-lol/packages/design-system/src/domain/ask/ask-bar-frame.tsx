import { ArrowUp, Square } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type AskBarFrameProps = ComponentProps<"form"> & {
  /**
   * The field. Give it `scout-ask__input` for the bar's own type and
   * placeholder. A list it opens (mentions) may position itself against the
   * frame, which never clips.
   */
  children: ReactNode;
  /**
   * What sits at the end of the field's row: usually one `AskSendButton`. Give
   * any other button in the frame `data-focus-ring-container`: the frame's ring
   * is the field's, so each button shows its own.
   */
  actions: ReactNode;
  /** Above the field, inside the frame: attached images and their notices. */
  attachments?: ReactNode;
  disabled?: boolean;
  invalid?: boolean;
};

/**
 * The bar around an ask field. `AskBar` is the ready one-line version; use the
 * frame when the page brings its own field. Every other prop, `ref` included,
 * goes to the form.
 */
export function AskBarFrame({
  children,
  actions,
  attachments,
  disabled = false,
  invalid = false,
  className,
  ...props
}: AskBarFrameProps) {
  return (
    <form
      {...props}
      data-focus-ring-container
      className={cn("scout-ask__bar", className)}
      data-disabled-bar={disabled ? "true" : undefined}
      data-invalid={invalid ? "true" : undefined}
    >
      {attachments === undefined ? null : (
        <div className="scout-ask__attachments">{attachments}</div>
      )}
      <div className="scout-ask__row">
        <div className="scout-ask__field">{children}</div>
        <div className="scout-ask__actions">{actions}</div>
      </div>
    </form>
  );
}

export type AskSendButtonProps = {
  disabled?: boolean;
  /** While an answer is coming: the button stops it instead of sending. */
  onStop?: (() => void) | undefined;
};

/** The round button: "Send", or "Stop" when `onStop` is given. */
export function AskSendButton({
  disabled = false,
  onStop,
}: AskSendButtonProps) {
  if (onStop !== undefined) {
    return (
      <button
        key="stop"
        type="button"
        data-focus-ring-container
        className="scout-ask__send"
        aria-label="Stop"
        disabled={disabled}
        onClick={onStop}
      >
        <Square size={18} fill="currentColor" aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      key="send"
      type="submit"
      data-focus-ring-container
      className="scout-ask__send"
      aria-label="Send"
      disabled={disabled}
    >
      <ArrowUp size={22} aria-hidden="true" />
    </button>
  );
}
