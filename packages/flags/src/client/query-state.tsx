import { Button } from "@shepherdjerred/console-ui";
import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded";

export function FlagsReadFailure(props: {
  readonly label: string;
  readonly errors: LoadedErrors;
  readonly onRetry: () => void;
}) {
  return (
    <div className="ui-state">
      <p className="ui-field-error" role="alert">
        {props.label} {Loaded.messageOf(props.errors[0].error)}
      </p>
      <Button type="button" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function FlagsRefreshNotice() {
  return (
    <p className="ui-muted" role="status">
      Showing the last known data. The latest refresh failed.
    </p>
  );
}
