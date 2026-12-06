export type ToastRegionProps = {
  readonly message: string | null;
};

export function ToastRegion({ message }: ToastRegionProps): React.JSX.Element {
  return (
    <div
      className={`lm-toast${message === null ? "" : " is-open"}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {message ?? ""}
    </div>
  );
}
