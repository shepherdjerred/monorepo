import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { Outlet, useLocation } from "react-router";
import {
  AppHeader,
  AppWorkspaceFrame,
  GlobalFooter,
  MarketingHeader,
} from "@scout-for-lol/design-system/layout";
import {
  ContractMismatchBanner,
  useBackendVersion,
} from "#src/components/chrome/version-info.tsx";
import {
  analyticsContextRoute,
  resolvedAnalyticsContextRoute,
  startAnalyticsCapture,
  stopAnalyticsCapture,
  subscribeAnalyticsContext,
  trackPageview,
} from "#src/lib/analytics.ts";
import { normalizePath } from "#src/lib/analytics-path.ts";
import { useAnalyticsIdentity } from "#src/hooks/use-analytics-identity.ts";
import { FeedbackPrompt } from "#src/components/dialogs/feedback-prompt.tsx";
import { UserMenu } from "#src/components/chrome/user-menu.tsx";
import { deployedIdentity } from "#src/lib/build-info.ts";
import {
  docsOrigin,
  marketingOrigin,
} from "#src/lib/routes/surface-origins.ts";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  resolveAppShellMode,
  shouldRenderGlobalFooter,
} from "#src/lib/routes/app-navigation.ts";
import { ExploreRunsProvider } from "#src/components/explore/explore-runs-provider.tsx";
import { useRoutePresentation } from "#src/hooks/use-route-presentation.ts";

const AppNavigation = queryComponent<Record<string, never>>(
  "scout:app-navigation",
  () =>
    import("#src/components/chrome/app-navigation.tsx").then((m) => ({
      default: m.AppNavigation,
    })),
  () => null,
);

/**
 * Top-level chrome shared by every route (login included): the contract
 * mismatch banner above the routed content and the deployed-release footer
 * below it. Mirrors the old `App` wrapper — the routed page renders through
 * the {@link Outlet}.
 */
export function RootLayout() {
  useRoutePresentation();
  const location = useLocation();
  // The bundle bakes no build number or commit (its bytes are content-only,
  // so unchanged rebuilds are retained); the footer names the deployed
  // backend instead, from the same fetch the mismatch chip uses.
  const deployed = deployedIdentity(useBackendVersion().data);

  // Identity is synced here, not in `RequireSession`, because `/login` is
  // mounted outside that guard — see the hook for why that matters.
  const { sessionResolved, username } = useAnalyticsIdentity();
  const shellMode = resolveAppShellMode(
    location.pathname,
    username !== undefined,
  );
  const navigation = shellMode === "workspace" ? <AppNavigation /> : undefined;

  // analytics is initialised opted out, and this is the one place that opens it.
  // Nothing — pageview or autocapture — may leave the browser until the session
  // has answered and the route's own context is attached, because analytics
  // cannot reattribute an event after the fact.
  const requiredContextRoute = analyticsContextRoute(location.pathname);
  const settledContextRoute = useSyncExternalStore(
    subscribeAnalyticsContext,
    resolvedAnalyticsContextRoute,
  );
  const ready =
    sessionResolved &&
    (requiredContextRoute === undefined ||
      requiredContextRoute === settledContextRoute);

  // Close before the browser can deliver mutation/replay observations for a
  // newly rendered unresolved route. Opening stays in the passive effect below
  // so the identity reconciliation effect always runs first.
  useLayoutEffect(() => {
    if (!ready) stopAnalyticsCapture();
  }, [ready]);

  // Report a templated pageview on initial load and every client-side
  // navigation. Dynamic segments collapse to route shapes so analytics never
  // receives guild, report, competition, or player identifiers.
  useEffect(() => {
    if (!ready) return;
    startAnalyticsCapture();
    trackPageview(normalizePath(location.pathname));
  }, [ready, location.pathname]);

  // Disable viewport overscroll / rubber-banding and snapping on Explore
  // routes so gestures scroll the conversation cleanly without bouncing the window.
  useEffect(() => {
    const isExplore = !shouldRenderGlobalFooter(location.pathname);
    if (!isExplore) return;
    const root = document.documentElement;
    const body = document.body;
    const previousRoot = root.style.overscrollBehavior;
    const previousBody = body.style.overscrollBehavior;
    root.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    return () => {
      root.style.overscrollBehavior = previousRoot;
      body.style.overscrollBehavior = previousBody;
    };
  }, [location.pathname]);

  // Someone signing in is still on the public site, so keeps its navigation.
  const header =
    username === undefined && location.pathname === "/login" ? (
      <MarketingHeader
        showSessionCta={false}
        origins={{ marketing: marketingOrigin, docs: docsOrigin }}
        extraLinks={[
          { label: "Champions", href: "/champions/", match: "prefix" },
        ]}
      />
    ) : (
      <AppHeader
        accountMenu={
          username === undefined ? undefined : <UserMenu username={username} />
        }
        mobileNavigation={navigation}
        origins={{ marketing: marketingOrigin, docs: docsOrigin }}
      />
    );

  return (
    <ExploreRunsProvider>
      <AppWorkspaceFrame
        header={header}
        notice={
          <>
            <ContractMismatchBanner />
            <aside aria-label="Feedback">
              <FeedbackPrompt />
            </aside>
          </>
        }
        sidebar={navigation}
        footer={
          shouldRenderGlobalFooter(location.pathname) ? (
            <GlobalFooter
              release={deployed?.release}
              commit={deployed?.commit}
              origins={{ marketing: marketingOrigin, docs: docsOrigin }}
            />
          ) : undefined
        }
      >
        <Outlet />
      </AppWorkspaceFrame>
    </ExploreRunsProvider>
  );
}
