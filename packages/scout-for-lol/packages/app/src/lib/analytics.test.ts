import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import { afterEach, describe, expect, test } from "vitest";
import type { CaptureOptions } from "@shepherdjerred/analytics-client/shared";
import {
  analyticsMeta,
  analyticsPrivacySettings,
  getSessionId,
  identifyUser,
  resetIdentity,
  setAnalyticsForTesting,
  analyticsContextRoute,
  clearGuildContext,
  resolveGuildContext,
  resolvedAnalyticsContextRoute,
  startAnalyticsCapture,
  stopAnalyticsCapture,
  syncAnalyticsIdentity,
  track,
  trackAndFlush,
  trackMutationMeta,
  trackOutboundClick,
  trackPageview,
  type AnalyticsConfig,
} from "#src/lib/analytics.ts";
import { normalizePath } from "#src/lib/analytics-path.ts";

type CapturedEvent = {
  event: string;
  properties: Record<string, string | number | boolean> | undefined;
  options: CaptureOptions | undefined;
};

type IdentityCall =
  | { kind: "identify"; distinctId: string }
  | { kind: "reset" }
  | { kind: "register"; properties: Record<string, string | number | boolean> }
  | {
      kind: "register_for_session";
      properties: Record<string, string | number | boolean>;
    }
  | { kind: "unregister_for_session"; property: string }
  | { kind: "opt_in" }
  | { kind: "opt_out" };

const TEST_CONFIG: AnalyticsConfig = {
  projectToken: "phc_test",
  ingestHost: "https://t.sjer.red",
  siteKey: "scout-beta",
  siteDomain: "beta.scout-for-lol.com",
  captureFriction: true,
};

/** Identity calls from the most recent `installClient`/`installDisabledClient`. */
let identityCalls: IdentityCall[] = [];

// Mirrors the identity the analytics client persists across page loads. The
// module under test keeps no identity state of its own, so this stand-in is
// the whole picture — and it is what lets a test reproduce a full-page
// navigation, where the client remembers a person the freshly-loaded module
// never saw.
let identified = false;
let distinctId = "anonymous-0";

// Takes `config` positionally with no default: a default parameter would treat
// `install(undefined)` as "use TEST_CONFIG" and silently enable the client the
// disabled-path tests rely on being off.
function install(config: AnalyticsConfig | undefined): CapturedEvent[] {
  const calls: CapturedEvent[] = [];
  identityCalls = [];
  identified = false;
  distinctId = "anonymous-0";
  setAnalyticsForTesting(
    {
      capture(event, properties, options) {
        calls.push({ event, properties, options });
      },
      identify(id) {
        identified = true;
        distinctId = id;
        identityCalls.push({ kind: "identify", distinctId: id });
      },
      reset() {
        identified = false;
        // The client mints a fresh anonymous id on reset; the new person must not
        // inherit the old one.
        distinctId = "anonymous-after-reset";
        identityCalls.push({ kind: "reset" });
      },
      isIdentified: () => identified,
      getDistinctId: () => distinctId,
      getSessionId: () => "session-1",
      optInCapturing() {
        identityCalls.push({ kind: "opt_in" });
      },
      optOutCapturing() {
        identityCalls.push({ kind: "opt_out" });
      },
      register(properties) {
        identityCalls.push({ kind: "register", properties });
      },
      registerForSession(properties) {
        identityCalls.push({ kind: "register_for_session", properties });
      },
      unregisterForSession(property) {
        identityCalls.push({ kind: "unregister_for_session", property });
      },
    },
    config,
  );
  return calls;
}

function installClient(): CapturedEvent[] {
  return install(TEST_CONFIG);
}

function installDisabledClient(): CapturedEvent[] {
  return install(undefined);
}

function fakeClick(
  overrides: Partial<{
    defaultPrevented: boolean;
    button: number;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  }> = {},
): {
  preventDefault: () => void;
  prevented: boolean;
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
} {
  return {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

afterEach(() => {
  setAnalyticsForTesting(undefined, undefined);
});

describe("normalizePath", () => {
  test("templates dynamic identifiers", () => {
    expect(normalizePath("/g/123456789012345678")).toBe("/g/:guildId");
    expect(normalizePath("/g/123/players/SomeAlias")).toBe(
      "/g/:guildId/players/:alias",
    );
    // The manage tab is a sub-route; knownRoute is a closed allowlist, so
    // omitting it would report every manage pageview as /not-found.
    expect(normalizePath("/g/123/players/SomeAlias/manage")).toBe(
      "/g/:guildId/players/:alias/manage",
    );
    expect(normalizePath("/g/123/reports/45/edit")).toBe(
      "/g/:guildId/reports/:reportId/edit",
    );
    expect(normalizePath("/g/123/competitions/7")).toBe(
      "/g/:guildId/competitions/:competitionId",
    );
    expect(normalizePath("/players/42")).toBe("/players/:playerId");
    expect(normalizePath("/players/42/matches/NA1_123456789")).toBe(
      "/players/:playerId/matches/:matchId",
    );
    expect(normalizePath("/champions")).toBe("/champions");
    expect(normalizePath("/champions/22")).toBe("/champions/:championId");
    expect(normalizePath("/compare/3/7")).toBe("/compare/:left/:right");
    expect(normalizePath("/champions/103/middle/vs/134")).toBe(
      "/champions/:championId/:lane/vs/:opponentChampionId",
    );
    expect(normalizePath("/live")).toBe("/live");
    expect(normalizePath("/live/NA1_5500000777")).toBe("/live/:riotMatchId");
    expect(normalizePath("/servers/123")).toBe("/servers/:guildId");
    expect(normalizePath("/halls/123")).toBe("/halls/:guildId");
    expect(normalizePath("/challenges/template-123")).toBe(
      "/challenges/:templateId",
    );
    expect(normalizePath("/challenges/drafts/draft-123")).toBe(
      "/challenges/drafts/:draftId",
    );
    expect(normalizePath("/clash")).toBe("/clash");
    expect(normalizePath("/challenge-runs/run-123")).toBe(
      "/challenge-runs/:runId",
    );
    expect(normalizePath("/duels/123/events/event-123/standings")).toBe(
      "/duels/:guildId/events/:eventId/standings",
    );
    expect(normalizePath("/duels/123/series/series-123")).toBe(
      "/duels/:guildId/series/:seriesId",
    );
  });

  test("preserves known static routes and rejects unknown routes", () => {
    expect(normalizePath("/g/123/reports/new")).toBe("/g/:guildId/reports/new");
    expect(normalizePath("/g/123/reports/help")).toBe(
      "/g/:guildId/reports/help",
    );
    expect(normalizePath("/login")).toBe("/login");
    expect(normalizePath("/manage")).toBe("/manage");
    expect(normalizePath("/players")).toBe("/players");
    expect(normalizePath("/something/private")).toBe("/not-found");
  });

  test("templates explore conversation ids", () => {
    expect(normalizePath("/explore")).toBe("/explore");
    expect(normalizePath("/explore/matches/NA1_5635906026")).toBe(
      "/explore/matches/:matchId",
    );
    expect(normalizePath("/explore/1b4e28ba-2fa1-41d2-883f-0016d3cca427")).toBe(
      "/explore/:conversationId",
    );
  });

  test("never lets a share token reach analytics", () => {
    // The token is the share credential; only the template may leave the app.
    expect(normalizePath("/explore/s/8fb2f83f6a4e4f0f9d9c1c2d3e4f5a6b")).toBe(
      "/explore/s/:shareToken",
    );
    expect(normalizePath("/explore/s")).toBe("/not-found");
  });

  test("templates Dares Dare ids", () => {
    expect(normalizePath("/dares")).toBe("/dares");
    expect(normalizePath("/dares/42")).toBe("/dares/:dareId");
  });
});

describe("privacy settings", () => {
  test("uses first-party privacy-safe capture defaults and opt-out gate", () => {
    const settings = analyticsPrivacySettings(TEST_CONFIG);
    expect(settings).toEqual({
      capturePageview: false,
      capturePageleave: true,
      captureWebVitals: true,
      captureFriction: true,
      respectDnt: true,
      respectGpc: true,
      optOutByDefault: true,
    });
  });

  test("disables friction signals when the site registry says false", () => {
    expect(
      analyticsPrivacySettings({ ...TEST_CONFIG, captureFriction: false })
        .captureFriction,
    ).toBe(false);
  });

  test("exposes active session id when analytics client is installed", () => {
    expect(getSessionId()).toBeUndefined();
    installClient();
    expect(getSessionId()).toBe("session-1");
  });
});

// The server's opaque `analyticsUserId`, not a Discord snowflake — the distinct
// id is the durable join key for a person's events and recordings.
const ANALYTICS_USER_ID = "7316395a-b815-49d8-9794-9b56b3ce81c0";

/**
 * Reproduce a full-page navigation: analytics still holds `id` from before, while
 * the module has no memory of it. Every identity bug in this file has lived in
 * that gap, so the tests have to be able to open it.
 */
function persistIdentity(id: string): void {
  identified = true;
  distinctId = id;
  identityCalls = [];
}

describe("identity", () => {
  test("identifies once per analytics user id", () => {
    installClient();
    identifyUser(ANALYTICS_USER_ID);
    identifyUser(ANALYTICS_USER_ID);
    expect(identityCalls).toEqual([
      { kind: "identify", distinctId: ANALYTICS_USER_ID },
    ]);
  });

  test("re-identifies after a sign out resets the person", () => {
    installClient();
    identifyUser(ANALYTICS_USER_ID);
    resetIdentity();
    identifyUser(ANALYTICS_USER_ID);
    expect(identityCalls).toEqual([
      { kind: "identify", distinctId: ANALYTICS_USER_ID },
      { kind: "reset" },
      { kind: "identify", distinctId: ANALYTICS_USER_ID },
    ]);
  });

  // Session-scoped, not durable: the workspace clears this from a React effect
  // cleanup that a closed tab never runs, so a durable super property would
  // outlive the visit in localStorage and mis-attribute the next one.
  test("scopes the guild super property to the session", () => {
    installClient();
    resolveGuildContext(
      "/g/123456789012345678",
      DiscordGuildIdSchema.parse("123456789012345678"),
    );
    clearGuildContext();
    expect(identityCalls).toEqual([
      {
        kind: "register_for_session",
        properties: { guild_id: "123456789012345678" },
      },
      { kind: "unregister_for_session", property: "guild_id" },
    ]);
  });

  // An anonymous visitor's distinct id must survive: resetting it on every
  // logged-out render is the unique-visitor regression this PR exists to fix.
  test("leaves an anonymous visitor's distinct id alone", () => {
    installClient();
    resetIdentity();
    expect(identityCalls).toEqual([]);
  });

  // The sign-out menu is only one way a session ends. An expired or revoked
  // cookie runs no handler, and after the reload module state is fresh while
  // analytics still holds the previous person.
  test("resets an identity persisted from an earlier page load", () => {
    installClient();
    persistIdentity(ANALYTICS_USER_ID);
    resetIdentity();
    expect(identityCalls).toEqual([{ kind: "reset" }]);
  });

  // Switching accounts needs no logout: /login stays reachable while an old
  // session is valid, and the OAuth callback overwrites the cookie. After that
  // full-page return the module is fresh but analytics still holds account A, so
  // identifying B straight over the top would alias the two into one person.
  test("resets before identifying a different person", () => {
    installClient();
    persistIdentity("account-a");
    identifyUser("account-b");
    expect(identityCalls).toEqual([
      { kind: "reset" },
      { kind: "identify", distinctId: "account-b" },
    ]);
  });

  // The mirror case: after a plain reload the module has no memory, but analytics
  // already holds this exact person, so re-identifying would be a redundant
  // `$identify` on every cold load.
  test("does not re-identify the person analytics already holds", () => {
    installClient();
    persistIdentity(ANALYTICS_USER_ID);
    identifyUser(ANALYTICS_USER_ID);
    expect(identityCalls).toEqual([]);
  });

  test("stays inert when analytics never initialized", () => {
    setAnalyticsForTesting(undefined, undefined);
    identityCalls = [];
    identifyUser(ANALYTICS_USER_ID);
    resetIdentity();
    resolveGuildContext(
      "/g/123456789012345678",
      DiscordGuildIdSchema.parse("123456789012345678"),
    );
    startAnalyticsCapture();
    expect(identityCalls).toEqual([]);
  });
});

describe("syncAnalyticsIdentity", () => {
  // Session queries run with retries disabled, so a single transient failure
  // is permanent for the visit. Treating "no answer" as "signed out" would
  // reset a live identity and leave the rest of the visit anonymous while the
  // cookie is still perfectly valid.
  test("leaves a live identity alone when the session query has not succeeded", () => {
    installClient();
    persistIdentity(ANALYTICS_USER_ID);
    // A failed query and an in-flight one are indistinguishable here, and both
    // must be inert.
    syncAnalyticsIdentity({
      sessionResolved: false,
      analyticsUserId: undefined,
    });
    expect(identityCalls).toEqual([]);
  });

  test("resets only on a successful signed-out answer", () => {
    installClient();
    persistIdentity(ANALYTICS_USER_ID);
    syncAnalyticsIdentity({
      sessionResolved: true,
      analyticsUserId: undefined,
    });
    expect(identityCalls).toEqual([{ kind: "reset" }]);
  });

  test("identifies on a successful signed-in answer", () => {
    installClient();
    syncAnalyticsIdentity({
      sessionResolved: true,
      analyticsUserId: ANALYTICS_USER_ID,
    });
    expect(identityCalls).toEqual([
      { kind: "identify", distinctId: ANALYTICS_USER_ID },
    ]);
  });
});

describe("capture gate", () => {
  test("opens once, however many times it is asked", () => {
    installClient();
    startAnalyticsCapture();
    startAnalyticsCapture();
    expect(identityCalls).toEqual([{ kind: "opt_in" }]);
  });

  // `reset()` clears consent along with the person, and this app's
  // configured default is opted OUT. Without the re-opt-in, the first sign-out
  // or account switch after the gate opened would stop capture permanently and
  // silently for that browser — a far worse failure than the one the gate fixes.
  test("re-opts in after a reset that follows the gate opening", () => {
    installClient();
    startAnalyticsCapture();
    persistIdentity("account-a");
    resetIdentity();
    expect(identityCalls).toEqual([{ kind: "reset" }, { kind: "opt_in" }]);
  });

  test("an account switch after the gate opening also re-opts in", () => {
    installClient();
    startAnalyticsCapture();
    persistIdentity("account-a");
    identifyUser("account-b");
    expect(identityCalls).toEqual([
      { kind: "reset" },
      { kind: "opt_in" },
      { kind: "identify", distinctId: "account-b" },
    ]);
  });

  // The mirror: a reset during reconciliation, before the gate opens, must not
  // open it early — that is exactly the window the gate exists to keep shut.
  test("does not open the gate on a reset before it was opened", () => {
    installClient();
    persistIdentity("account-a");
    resetIdentity();
    expect(identityCalls).toEqual([{ kind: "reset" }]);
  });

  test("closes while context is unresolved and reopens after it settles", () => {
    installClient();
    startAnalyticsCapture();
    stopAnalyticsCapture();
    stopAnalyticsCapture();
    startAnalyticsCapture();
    expect(identityCalls).toEqual([
      { kind: "opt_in" },
      { kind: "opt_out" },
      { kind: "opt_in" },
    ]);
  });
});

describe("route analytics context", () => {
  test("identifies the routes that carry context beyond identity", () => {
    expect(analyticsContextRoute("/g/123")).toBe("/g/123");
    expect(analyticsContextRoute("/g/123/players/Someone")).toBe("/g/123");
    expect(analyticsContextRoute("/halls/123")).toBe("/halls/123");
    expect(analyticsContextRoute("/duels/123/events/event-1")).toBe(
      "/duels/123",
    );
    expect(analyticsContextRoute("/dares")).toBe("/dares");
    expect(analyticsContextRoute("/dares/settings")).toBe("/dares");
    expect(analyticsContextRoute("/bucksomething")).toBeUndefined();
    expect(analyticsContextRoute("/")).toBeUndefined();
    expect(analyticsContextRoute("/login")).toBeUndefined();
  });

  // Unresolved is the default, so a guild route is never ready on first render.
  // The gate reads this, and a pending answer must look different from "no
  // guild" — otherwise the entry pageview escapes before access resolves.
  test("reports no settled route until one resolves", () => {
    installClient();
    expect(resolvedAnalyticsContextRoute()).toBeUndefined();

    resolveGuildContext(
      "/g/123",
      DiscordGuildIdSchema.parse("818851787542395619"),
    );
    expect(resolvedAnalyticsContextRoute()).toBe("/g/123");

    clearGuildContext();
    expect(resolvedAnalyticsContextRoute()).toBeUndefined();
  });

  // Access resolved but denied is a settled answer: the route becomes ready so
  // the pageview is not withheld forever, but no guild is attached.
  test("settles the route even when access is denied", () => {
    installClient();
    resolveGuildContext("/g/123", undefined);
    expect(resolvedAnalyticsContextRoute()).toBe("/g/123");
    expect(identityCalls).toEqual([
      { kind: "unregister_for_session", property: "guild_id" },
    ]);
  });
});

describe("track", () => {
  test("emits analytics events with bounded properties and site identity", () => {
    const calls = installClient();
    track("ai_edit_applied");
    track("report_preset_used", { category: "Champions" });
    expect(calls).toEqual([
      {
        event: "ai_edit_applied",
        properties: {
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "report_preset_used",
        properties: {
          category: "Champions",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
    ]);
  });

  test("consumer profile events carry only result state and entry surface", () => {
    const calls = installClient();
    track("player_search_performed", {
      outcome: "results",
      surface: "players_page",
    });
    track("player_profile_opened", {
      outcome: "succeeded",
      surface: "search_results",
    });
    track("player_profile_filter_changed", {
      kind: "queues",
      action: "explicit_selection",
    });
    track("champion_comparison_opened", { outcome: "succeeded" });
    track("champions_index_opened", { outcome: "succeeded" });
    track("champions_filter_changed", { kind: "servers" });
    track("players_roster_opened", { outcome: "succeeded" });
    track("players_filter_changed", { kind: "servers" });
    track("match_detail_opened", { outcome: "succeeded" });
    track("match_timeline_viewed", { outcome: "not_captured" });

    expect(calls).toEqual([
      {
        event: "player_search_performed",
        properties: {
          outcome: "results",
          surface: "players_page",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "player_profile_opened",
        properties: {
          outcome: "succeeded",
          surface: "search_results",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "player_profile_filter_changed",
        properties: {
          kind: "queues",
          action: "explicit_selection",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "champion_comparison_opened",
        properties: {
          outcome: "succeeded",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "champions_index_opened",
        properties: {
          outcome: "succeeded",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "champions_filter_changed",
        properties: {
          kind: "servers",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "players_roster_opened",
        properties: {
          outcome: "succeeded",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "players_filter_changed",
        properties: {
          kind: "servers",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "match_detail_opened",
        properties: {
          outcome: "succeeded",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
      {
        event: "match_timeline_viewed",
        properties: {
          outcome: "not_captured",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
    ]);
  });

  test("no-ops when analytics configuration is absent", () => {
    const calls = installDisabledClient();
    track("login_click");
    expect(calls).toEqual([]);
  });
});

describe("trackPageview", () => {
  test("emits a normalized pageview without query strings or identifiers", () => {
    const calls = installClient();
    trackPageview("/g/123/reports/45");
    expect(calls).toEqual([
      {
        event: "$pageview",
        properties: {
          $current_url:
            "https://beta.scout-for-lol.com/app/g/:guildId/reports/:reportId",
          $pathname: "/app/g/:guildId/reports/:reportId",
          $host: "beta.scout-for-lol.com",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
        options: undefined,
      },
    ]);
  });
});

describe("analyticsMeta + trackMutationMeta", () => {
  test("analyticsMeta wraps the event name", () => {
    expect(analyticsMeta("report_created")).toEqual({
      analyticsEvent: "report_created",
    });
  });

  test("records bounded mutation outcomes", () => {
    const calls = installClient();
    trackMutationMeta(analyticsMeta("report_created"), "success");
    trackMutationMeta(analyticsMeta("subscription_removed"), "success", {
      kind: "removed",
    });
    expect(
      calls.map(({ event, properties }) => ({ event, properties })),
    ).toEqual([
      {
        event: "report_created",
        properties: {
          outcome: "success",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
      },
      {
        event: "subscription_removed",
        properties: {
          kind: "removed",
          site_key: "scout-beta",
          site_hostname: "beta.scout-for-lol.com",
        },
      },
    ]);
  });

  test("ignores absent and unknown-event metadata", () => {
    const calls = installClient();
    trackMutationMeta(undefined, "success");
    trackMutationMeta({}, "success");
    trackMutationMeta({ analyticsEvent: "not_a_real_event" }, "success");
    expect(calls).toEqual([]);
  });
});

describe("navigation capture", () => {
  test("keeps native navigation when analytics is disabled", () => {
    const calls = installDisabledClient();
    const click = fakeClick();
    trackOutboundClick(click, "login_click", "/api/auth/discord/start");
    expect(click.prevented).toBe(false);
    expect(calls).toEqual([]);
  });

  test("keeps native behavior for modified clicks", () => {
    const calls = installClient();
    const click = fakeClick({ metaKey: true });
    trackOutboundClick(click, "bot_install_click", "/api/discord/install");
    expect(click.prevented).toBe(false);
    expect(calls[0]?.event).toBe("bot_install_click");
  });

  test("uses immediate beacon transport before programmatic navigation", async () => {
    const calls = installClient();
    await trackAndFlush("sign_out");
    expect(calls[0]?.options).toEqual({
      sendInstantly: true,
      transport: "sendBeacon",
    });
  });

  test("snapshots pre-login anonymous distinct id on login_click and clears it after identify", () => {
    const storageMap = new Map<string, string>();
    const storage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
    };
    const originalSessionStorage = Reflect.get(globalThis, "sessionStorage");
    const originalLocalStorage = Reflect.get(globalThis, "localStorage");
    Reflect.set(globalThis, "sessionStorage", storage);
    Reflect.set(globalThis, "localStorage", storage);
    try {
      installClient();
      const click = fakeClick({ metaKey: true });
      trackOutboundClick(click, "login_click", "/api/auth/discord/start");
      expect(storageMap.get("scout_pre_login_aid")).toBe("anonymous-0");

      identifyUser(ANALYTICS_USER_ID);
      expect(storageMap.get("scout_pre_login_aid")).toBeUndefined();
    } finally {
      Reflect.set(globalThis, "sessionStorage", originalSessionStorage);
      Reflect.set(globalThis, "localStorage", originalLocalStorage);
    }
  });
});
