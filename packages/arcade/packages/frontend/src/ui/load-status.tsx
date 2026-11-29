export function LoadError({
  message,
  retry,
  fetching,
}: {
  readonly message: string;
  readonly retry: () => void;
  readonly fetching: boolean;
}) {
  return (
    <div className="notice">
      <p role="alert">{message}</p>
      <button type="button" disabled={fetching} onClick={retry}>
        Try again
      </button>
    </div>
  );
}
