import type { ReactNode } from "react";

/** A region waiting for its data. */
export function LoadingState({
  label = "Loading",
}: {
  readonly label?: string;
}) {
  return (
    <div className="stormPanel statsState" role="status">
      <p>{label}…</p>
      <progress aria-label={label} />
    </div>
  );
}

/** A region whose data didn't load. */
export function ErrorState({
  message,
  onRetry,
  retryLabel = "Try again",
}: {
  readonly message: string;
  readonly onRetry: () => void;
  readonly retryLabel?: string;
}) {
  return (
    <div className="stormPanel statsState" role="alert">
      <p>
        <b>This didn&apos;t load.</b> {message}
      </p>
      <button type="button" className="statsButton" onClick={onRetry}>
        {retryLabel}
      </button>
    </div>
  );
}

/** A region with nothing to show, such as a search without results. */
export function EmptyState({
  children,
  action,
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="stormPanel statsState">
      <p>{children}</p>
      {action}
    </div>
  );
}

/** Above data that is still shown after a refresh failed. */
export function StaleNotice({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <div className="stormPanel statsState statsStale" role="status">
      <p>
        <b>These numbers may be out of date.</b> {message}
      </p>
      <button type="button" className="statsButton" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
