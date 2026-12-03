import { Button } from "@shepherdjerred/console-ui";
import { Loaded, type LoadedMeta } from "@shepherdjerred/loaded/index.ts";

export function IncidentLoadError({
  message,
  fetching,
  retry,
}: {
  readonly message: string;
  readonly fetching: boolean;
  readonly retry: () => void;
}) {
  return (
    <div className="error-state">
      <p role="alert">{message}</p>
      <Button type="button" disabled={fetching} onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

export function IncidentRefreshWarning({
  errors,
}: {
  readonly errors: LoadedMeta["errors"];
}) {
  const error = errors[0];
  if (error === undefined) return null;
  return (
    <p className="inc-notice" data-sev="warning" role="status">
      Showing the last available data. Refresh failed.{" "}
      {Loaded.messageOf(error.error)}
    </p>
  );
}
