import { useState } from "react";

export function InlineComposer(props: {
  readonly label: string;
  readonly submitLabel: string;
  readonly initialText?: string;
  readonly onSubmit: (text: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState(props.initialText ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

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
      <label className="sr-only">{props.label}</label>
      <textarea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
        placeholder="Write reply… (*italic*, 2-space indent for code)"
        rows={4}
        disabled={submitting}
      />
      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}
      <div className="hn-composer-actions">
        <span className="hn-format-hint">
          HN formatting: *italic*, blank line for paragraph, 2 spaces for code
        </span>
        <div style={{ display: "flex", gap: "6px" }}>
          <button
            type="submit"
            className="hn-btn hn-btn-primary"
            disabled={submitting || text.trim().length === 0}
          >
            {submitting ? "Posting…" : props.submitLabel}
          </button>
          <button
            type="button"
            className="hn-btn"
            disabled={submitting}
            onClick={props.onCancel}
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
