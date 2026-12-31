import { createRootRoute, redirect } from "@tanstack/react-router";
import { newAddress } from "@shepherdjerred/storm-stats/shared/next/redirects.ts";
import {
  Frame,
  NotFoundPage,
} from "@shepherdjerred/storm-stats/next/frame/frame.tsx";

export const rootRoute = createRootRoute({
  component: Frame,
  notFoundComponent: NotFoundPage,
  // The server redirects old addresses too. This covers links inside the site,
  // and the redirects that depend on a fragment, which servers never see.
  beforeLoad: ({ location }) => {
    const href = newAddress({
      pathname: location.pathname,
      search: location.searchStr,
      hash: location.hash,
    });
    if (href !== null) redirect({ href, replace: true, throw: true });
  },
});
