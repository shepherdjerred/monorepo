import { Check, Copy } from "lucide-react";
import { useCallback, useRef, useState } from "react";

const FEEDBACK_RESET_MS = 2000;

type CopyFeedback = {
  readonly status: "idle" | "copied" | "failed";
  readonly sequence: number;
};

export type CopyCommandButtonProps = {
  readonly command: string;
  readonly ariaLabel: string;
  readonly buttonLabel?: string;
};

function feedbackMessage(feedback: CopyFeedback): string {
  if (feedback.status === "idle") return "";
  const base = feedback.status === "copied" ? "Copied" : "Copy failed";
  // Alternate trailing NBSP so repeat clicks mutate the live region for VoiceOver.
  return feedback.sequence % 2 === 1 ? `${base}\u{00A0}` : base;
}

/**
 * Accessible copyable CLI command control following the `copy-button` guidance:
 * `<button type="button">` stays enabled during feedback, `role="status"` sits
 * outside the button, visibility toggles via `opacity` only, clipboard errors
 * display visible `"Copy failed"` text, repeat announcements deduplicate with
 * `\u{00A0}`, and feedback clears after 2000ms while canceling prior timers.
 */
export function CopyCommandButton({
  command,
  ariaLabel,
  buttonLabel = "Copy",
}: CopyCommandButtonProps): React.JSX.Element {
  const [feedback, setFeedback] = useState<CopyFeedback>({
    status: "idle",
    sequence: 0,
  });
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cleanupRef = useCallback(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  function scheduleReset(): void {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setFeedback((prev) => ({ status: "idle", sequence: prev.sequence }));
    }, FEEDBACK_RESET_MS);
  }

  async function handleCopy(): Promise<void> {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(command);
      setFeedback((prev) => ({
        status: "copied",
        sequence: prev.sequence + 1,
      }));
    } catch {
      setFeedback((prev) => ({
        status: "failed",
        sequence: prev.sequence + 1,
      }));
    }
    scheduleReset();
  }

  const Icon = feedback.status === "copied" ? Check : Copy;
  const visible = feedback.status !== "idle";

  return (
    <span className="hub-agents-copy-wrap" ref={cleanupRef}>
      <code className="hub-agents-copy-code" title={command}>
        {command}
      </code>
      <button
        type="button"
        className="hub-agents-copy-btn"
        aria-label={ariaLabel}
        onClick={() => {
          void handleCopy();
        }}
      >
        <Icon size={13} aria-hidden="true" />
        <span>{buttonLabel}</span>
      </button>
      <span
        role="status"
        aria-live="polite"
        className="hub-agents-copy-feedback"
        data-visible={visible ? "true" : "false"}
        data-tone={feedback.status === "failed" ? "error" : "ok"}
      >
        {feedbackMessage(feedback)}
      </span>
    </span>
  );
}
