import {
  Banner,
  Button,
  State,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { errorMessage } from "#client/trpc.ts";

export type ExplorePanelProps = {
  readonly days: number;
  readonly siteKey: string | undefined;
  readonly eventOptions: readonly PickerOption[];
  readonly siteOptions: readonly PickerOption[];
  readonly onSiteChange: (siteKey: string | undefined) => void;
};

export function ExploreStaleBanner({
  prefix,
  error,
  onRetry,
}: {
  readonly prefix: string;
  readonly error: unknown;
  readonly onRetry: () => void;
}): React.JSX.Element {
  return (
    <Banner
      severity="warning"
      role="status"
      actions={<Button onClick={onRetry}>Retry</Button>}
    >
      {prefix}: {errorMessage(error, "Refresh failed.")}
    </Banner>
  );
}

export function ExploreQueryError({
  error,
  fallback,
  onRetry,
}: {
  readonly error: unknown;
  readonly fallback: string;
  readonly onRetry: () => void;
}): React.JSX.Element {
  return (
    <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
      {errorMessage(error, fallback)}
    </State>
  );
}
