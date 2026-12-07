import { Banner } from "@shepherdjerred/console-ui";
import type { LoadedError } from "@shepherdjerred/loaded";

export function StaleBanner({
  errors,
  label,
}: {
  readonly errors: readonly LoadedError[];
  readonly label: string;
}): React.JSX.Element | null {
  if (errors.length === 0) return null;
  return (
    <Banner severity="warning" role="status">
      {label} could not be refreshed. Showing the last known data.
    </Banner>
  );
}
