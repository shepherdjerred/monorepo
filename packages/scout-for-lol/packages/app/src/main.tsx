import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ScoutThemeProvider } from "@scout-for-lol/design-system/runtime";
import { LoadingState } from "@scout-for-lol/design-system/domain/states";
import { FailureState } from "#src/components/page-notices.tsx";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import { RouterProvider } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import * as Sentry from "@sentry/react";
import { bugsinkBrowserOptions } from "@shepherdjerred/errors-config";
import { TRPCProvider, trpcClient } from "#src/lib/query/trpc.ts";
import { buildInfo } from "#src/lib/build-info.ts";
import { filterScoutAppBugsinkEvent } from "#src/lib/bugsink-filters.ts";
import { queryClient } from "#src/lib/query/query-client.ts";
import { forgetOnSessionChange } from "#src/lib/query/session-change.ts";
import { trpcOptions } from "#src/lib/query/trpc-options.ts";
import { createAppRouter } from "#src/router.tsx";
import { initAnalytics, track } from "#src/lib/analytics.ts";
import "#src/styles/global.css";

// The release is the site's content identity (`scout-site@sha256:…`) from the
// page's meta tag. The human-facing 2.0.0-<build> and commit come from the
// deployed backend's GET /api/version, never from the bytes.
Sentry.init({
  ...bugsinkBrowserOptions({
    dsn: "https://337945d2208840dca4a573be311a1bbb@logging.sjer.red/1",
    environment: import.meta.env.MODE,
    release: buildInfo.release,
  }),
  // Local dev shares this DSN with production; never report from `vite dev`.
  enabled: import.meta.env.PROD,
  beforeSend: filterScoutAppBugsinkEvent,
  // Monaco/VS Code CancellationError on unmount/nav — not app bugs.
  ignoreErrors: [
    /^Canceled$/,
    /^Cancelled$/,
    /^AbortError$/,
    /^The operation was aborted\.?$/,
  ],
});

// Product analytics. No-op unless the site build injected the
// analytics project/site configuration (prod/beta only) — see lib/analytics.ts.
initAnalytics();

// Recover from a stale dynamic-import chunk after a deploy. A still-open tab can
// reference a content-hashed chunk that a later deploy has aged out; Vite fires
// `vite:preloadError` when such an import fails. Reload once to pull the fresh
// shell + chunk graph, guarded by a short timestamp window so a genuinely broken
// chunk can't cause a reload loop. (The deploy keeps old hashes for a grace
// period so most stale imports still resolve — this is the last resort.)
const PRELOAD_RELOAD_KEY = "scout:preload-reloaded-at";
globalThis.addEventListener("vite:preloadError", () => {
  const lastReload = Number(sessionStorage.getItem(PRELOAD_RELOAD_KEY) ?? "0");
  if (Date.now() - lastReload < 10_000) {
    return; // already reloaded moments ago — the chunk is gone for good, stop.
  }
  sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now()));
  Sentry.captureMessage(
    "vite:preloadError — reloading to recover a stale chunk after deploy",
    "warning",
  );
  globalThis.location.reload();
});

const container = document.querySelector("#root");
if (container === null) {
  throw new Error("Missing #root mount point in index.html");
}

// Before the router: its loaders make the first reads.
forgetOnSessionChange(
  queryClient,
  trpcOptions.auth.sessionState.queryOptions().queryKey,
);

const router = createAppRouter();

createRoot(container).render(
  <StrictMode>
    <ScoutThemeProvider
      surface="app"
      onThemeChanged={(payload) => {
        track("theme_changed", payload);
      }}
    >
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          {/*
            One place decides what "not yet" and "could not" look like, so the
            call sites only say what they render when the data is there. A page
            with its own copy still overrides per-block.
          */}
          <LoadingBlockDefaults
            fallback={<LoadingState />}
            renderError={(errors) => (
              <FailureState
                level={2}
                title="Something went wrong"
                detail={Loaded.messageOf(errors[0].error)}
              />
            )}
          >
            <RouterProvider router={router} />
          </LoadingBlockDefaults>
        </TRPCProvider>
      </QueryClientProvider>
    </ScoutThemeProvider>
  </StrictMode>,
);
