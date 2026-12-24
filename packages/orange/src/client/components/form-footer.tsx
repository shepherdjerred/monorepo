/** The error line and buttons shared by the category and folder forms. */
export function FormFooter(props: {
  readonly submitLabel: string;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onCancel: (() => void) | undefined;
}) {
  return (
    <>
      {props.error !== null && (
        <p className="hn-form-error" role="alert">
          {props.error}
        </p>
      )}
      <div className="hn-form-actions">
        <button
          type="submit"
          className="hn-btn hn-btn-primary"
          disabled={props.pending}
        >
          {props.pending ? "Saving…" : props.submitLabel}
        </button>
        {props.onCancel !== undefined && (
          <button type="button" className="hn-btn" onClick={props.onCancel}>
            Cancel
          </button>
        )}
      </div>
    </>
  );
}
