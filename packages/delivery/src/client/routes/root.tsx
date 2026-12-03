import { Notice } from "#client/components/notices.tsx";
import {
  Link,
  Outlet,
  createRootRouteWithContext,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { Button, State } from "@shepherdjerred/console-ui";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import type { ChangeFeed } from "#client/change-feed.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { DeliveryShell } from "#client/shell/shell-nav.tsx";
import { DeliveryClientError } from "#shared/client.ts";

export type RouterContext = { queryClient: QueryClient; feed: ChangeFeed };

function RootLayout() {
  const { feed } = Route.useRouteContext();
  return (
    <DeliveryShell feed={feed}>
      <main id="main" tabIndex={-1}>
        <LoadingBlockDefaults
          fallback={<State kind="loading">Loading…</State>}
          renderError={([failure]) => <RouteError error={failure.error} />}
        >
          <Outlet />
        </LoadingBlockDefaults>
      </main>
    </DeliveryShell>
  );
}

export function NotFound() {
  return (
    <>
      <PageHeader title="Not found" takeFocus />
      <State kind="empty" action={<Link to="/">Return to the overview</Link>}>
        Nothing lives at this address.
      </State>
    </>
  );
}

/** The server's words for a failure, or a plain fallback when it gave none. */
function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? "Delivery could not load this page." : message;
}

/** A request the server refused as asked; asking again cannot change that. */
function refused(error: unknown) {
  return (
    error instanceof DeliveryClientError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

/**
 * A route that failed to load, inside the app's own layout, in the server's
 * words without its machine code. A request the server refused offers a way
 * out; anything else may pass on a retry.
 */
export function RouteError({
  error,
  recovery,
  onRetry,
}: {
  error: unknown;
  recovery?: ReactNode;
  onRetry?: () => void;
}) {
  const router = useRouter();
  if (error instanceof DeliveryClientError && error.status === 404)
    return <NotFound />;
  const final = refused(error);
  return (
    <>
      <PageHeader
        title={final ? "This page cannot be shown" : "Something went wrong"}
        takeFocus
      />
      <Notice
        tone="error"
        role="alert"
        actions={
          final ? (
            (recovery ?? <Link to="/">Return to the overview</Link>)
          ) : (
            <Button
              type="button"
              onClick={() => {
                if (onRetry === undefined) void router.invalidate();
                else onRetry();
              }}
            >
              Try again
            </Button>
          )
        }
      >
        {errorText(error)}
      </Notice>
    </>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
});
