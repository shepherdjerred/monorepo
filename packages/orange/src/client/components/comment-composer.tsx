import { useCallback, useState } from "react";

export function InlineComposer(props: {
  readonly label: string;
  readonly submitLabel: string;
  readonly pendingLabel?: string;
  readonly initialText?: string;
  readonly onSubmit: (text: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState(props.initialText ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const focusTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (el !== null) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);

  const submitComment = async (trimmed: string): Promise<void> => {
    setSubmitting(true);
    setErrorText(null);
    try {
      await props.onSubmit(trimmed);
      setText("");
      props.onCancel();
    } catch (error: unknown) {
      setErrorText(error instanceof Error ? error.message : "Action failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      className="hn-composer"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = text.trim();
        if (trimmed.length === 0) return;
        void submitComment(trimmed);
      }}
    >
      <textarea
        ref={focusTextarea}
        aria-label={props.label}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            const trimmed = text.trim();
            if (!submitting && trimmed.length > 0) {
              void submitComment(trimmed);
            }
          }
        }}
        rows={4}
        disabled={submitting}
      />
      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}
      <div className="hn-form-actions">
        <button
          type="submit"
          className="hn-btn"
          disabled={submitting || text.trim().length === 0}
        >
          {submitting ? (props.pendingLabel ?? "Posting…") : props.submitLabel}
        </button>
        <button
          type="button"
          className="hn-btn"
          disabled={submitting}
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <span className="hn-hint">
          *italic*, blank line for a paragraph, 2 spaces for code
        </span>
      </div>
    </form>
  );
}
