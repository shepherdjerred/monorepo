import {
  MarketingHeader,
  useNavbarSessionState,
  type MarketingExtraNavLink,
} from "@scout-for-lol/design-system/layout";
import {
  ScoutThemeProvider,
  type ScoutThemeChangedPayload,
} from "@scout-for-lol/design-system/runtime";
import { GET_STARTED_CLICK_EVENT } from "#src/lib/marketing-constants.ts";
import { APP_ORIGIN, DOCS_ORIGIN } from "#src/lib/marketing-constants.ts";

function captureThemeChange(payload: ScoutThemeChangedPayload): void {
  const analytics: unknown = Reflect.get(globalThis, "sjAnalytics");
  if (typeof analytics !== "object" || analytics === null) return;
  const capture: unknown = Reflect.get(analytics, "capture");
  if (typeof capture === "function") {
    Reflect.apply(capture, analytics, ["theme_changed", payload]);
  }
}

export function SharedNavbar(props: {
  currentPath?: string | undefined;
  extraLinks?: readonly MarketingExtraNavLink[] | undefined;
}) {
  const signedIn = useNavbarSessionState();

  return (
    <ScoutThemeProvider surface="marketing" onThemeChanged={captureThemeChange}>
      <MarketingHeader
        signedIn={signedIn}
        currentPath={props.currentPath}
        getStartedTrackingEvent={GET_STARTED_CLICK_EVENT}
        getStartedLocation="navbar"
        origins={{ app: APP_ORIGIN, docs: DOCS_ORIGIN }}
        extraLinks={props.extraLinks}
      />
    </ScoutThemeProvider>
  );
}
