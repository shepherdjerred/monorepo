import { Banner, Button, State } from "@shepherdjerred/console-ui";
import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded";

/** A read that failed: the message and a way to try again. */
export function FlagsReadFailure(props: {
  readonly label: string;
  readonly errors: LoadedErrors;
  readonly onRetry: () => void;
}) {
  return (
    <State
      kind="error"
      action={
        <Button type="button" onClick={props.onRetry}>
          Try again
        </Button>
      }
    >
      {props.label} {Loaded.messageOf(props.errors[0].error)}
    </State>
  );
}

/** Shown above data that is stale because the latest refresh failed. */
export function FlagsRefreshNotice() {
  return (
    <Banner severity="warning" role="status">
      Showing the last known data. The latest refresh failed.
    </Banner>
  );
}
