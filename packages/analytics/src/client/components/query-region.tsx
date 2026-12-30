import type { ReactNode } from "react";
import { Banner, Button, State } from "@shepherdjerred/console-ui";
import type { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { errorMessage } from "#client/trpc.ts";

/**
 * Renders a `Loaded<T>` query with consistent loading, fatal error, and
 * stale-refresh warning handling via `@shepherdjerred/loaded`.
 */
export function LoadedRegion<T>({
  state,
  loadingMessage,
  errorFallback,
  stalePrefix,
  onRetry,
  children,
}: {
  readonly state: Loaded<T>;
  readonly loadingMessage: string;
  readonly errorFallback: string;
  readonly stalePrefix: string;
  readonly onRetry: () => void;
  readonly children: (data: T) => ReactNode;
}): React.JSX.Element {
  return (
    <LoadingBlock
      values={{ data: state }}
      fallback={<State kind="loading">{loadingMessage}</State>}
      renderError={([failure]) => (
        <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
          {errorMessage(failure.error, errorFallback)}
        </State>
      )}
    >
      {({ data }, { errors }) => (
        <>
          {errors.length > 0 ? (
            <Banner
              severity="warning"
              role="status"
              actions={<Button onClick={onRetry}>Retry</Button>}
            >
              {stalePrefix}: {errorMessage(errors[0]?.error, "Refresh failed.")}
            </Banner>
          ) : null}
          {children(data)}
        </>
      )}
    </LoadingBlock>
  );
}
