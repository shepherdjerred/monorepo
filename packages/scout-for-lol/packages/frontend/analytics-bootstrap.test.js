import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    snapshot() {
      return Object.fromEntries(store.entries());
    },
  };
}

async function runBootstrap({
  dataset,
  sessionPayload,
  fetchOk = true,
  localStorageInitial = {},
  sessionStorageInitial = {},
  cookie = "",
  referrer = "",
  navigator = {},
  search = "",
  windowDoNotTrack,
}) {
  const source = await readFile(
    new URL("public/analytics-bootstrap.js", import.meta.url),
    "utf8",
  );
  const insertedScripts = [];
  const fetchCalls = [];

  class HTMLScriptElement {
    dataset = {};
  }

  const currentScript = new HTMLScriptElement();
  currentScript.dataset = dataset;

  const firstScript = {
    parentNode: {
      insertBefore(script) {
        insertedScripts.push(script);
      },
    },
  };

  const localStorage = createMemoryStorage(localStorageInitial);
  const sessionStorage = createMemoryStorage(sessionStorageInitial);

  let resolveFetch;
  const fetchDone = new Promise((resolve) => {
    resolveFetch = resolve;
  });

  const document = {
    currentScript,
    cookie,
    referrer,
    createElement() {
      const attrs = {};
      return {
        attrs,
        setAttribute(name, value) {
          attrs[name] = value;
        },
      };
    },
    getElementsByTagName() {
      return [firstScript];
    },
  };

  const window = {
    doNotTrack: windowDoNotTrack,
    localStorage,
    sessionStorage,
    async fetch(url, options) {
      fetchCalls.push({ url, options });
      return {
        ok: fetchOk,
        async json() {
          queueMicrotask(() => resolveFetch());
          return sessionPayload;
        },
      };
    },
    location: {
      origin: "https://beta.scout-for-lol.com",
      pathname: "/getting-started",
      search,
    },
  };

  vm.runInNewContext(source, {
    Array,
    Boolean,
    HTMLScriptElement,
    JSON,
    Object,
    URLSearchParams,
    document,
    navigator,
    window,
    decodeURIComponent,
  });

  return {
    insertedScripts,
    fetchCalls,
    localStorage,
    sessionStorage,
    document,
    window,
    fetchDone,
  };
}

const DEFAULT_DATASET = {
  analyticsProjectToken: "phc_test",
  analyticsIngestHost: "https://t.sjer.red",
  analyticsSiteKey: "scout-beta",
  analyticsSiteDomain: "beta.scout-for-lol.com",
  analyticsCaptureFriction: "true",
};

test("stores a bounded Pinterest touch only after a successful privacy-enabled bootstrap", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    search: "?utm_source=Pinterest&utm_campaign=winter-ads&click_id=private",
  });
  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const touch = JSON.parse(ctx.sessionStorage.getItem("scout_install_touch"));
  expect(touch).toEqual({
    source: "pinterest",
    observedAt: expect.any(Number),
    owner: null,
  });
  expect(JSON.stringify(touch)).not.toContain("private");
  expect(JSON.stringify(touch)).not.toContain("winter-ads");
});

test("a later privacy signal clears a previously stored touch", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    navigator: { globalPrivacyControl: true },
    sessionStorageInitial: { scout_install_touch: "old" },
  });
  expect(ctx.sessionStorage.getItem("scout_install_touch")).toBeNull();
  expect(ctx.fetchCalls).toHaveLength(0);
});

test("window DNT is honored even when navigator DNT is off", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    navigator: { doNotTrack: "0" },
    windowDoNotTrack: "1",
    sessionStorageInitial: { scout_install_touch: "old" },
  });
  expect(ctx.sessionStorage.getItem("scout_install_touch")).toBeNull();
  expect(ctx.fetchCalls).toHaveLength(0);
});

test("reconciles stale signed-in identity before loading first-party /t.js and replays queued captures", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    localStorageInitial: {
      _sj_aid: "stale-app-user",
      _sj_identified: "1",
    },
    sessionStorageInitial: {
      _sj_sid: "old-session|9999999999999",
      _sj_sprops: JSON.stringify({ guild_id: "12345" }),
    },
    cookie: "_sj_aid=stale-app-user",
  });

  // Before /trpc/auth.sessionState resolves, /t.js has not been inserted yet
  // and clicks are buffered on window.sjAnalytics.
  expect(ctx.insertedScripts).toHaveLength(0);
  ctx.window.sjAnalytics.capture("get_started_click", {
    cta_location: "home_hero",
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ctx.fetchCalls).toEqual([
    {
      url: "/trpc/auth.sessionState",
      options: {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      },
    },
  ]);

  // Stale identified user and guild_id were cleared before loading /t.js.
  expect(ctx.localStorage.snapshot()).toEqual({});
  expect(ctx.sessionStorage.snapshot()).toEqual({});
  expect(ctx.document.cookie).toContain("_sj_aid=;");

  expect(ctx.insertedScripts).toHaveLength(1);
  const loadedScript = ctx.insertedScripts[0];
  expect(loadedScript.src).toBe("https://t.sjer.red/t.js");
  expect(loadedScript.attrs).toEqual({
    "data-site": "scout-beta",
    "data-token": "phc_test",
    "data-ingest": "https://t.sjer.red",
    "data-allowed-hosts": "beta.scout-for-lol.com",
    "data-friction": "true",
  });

  const calls = [];
  ctx.window.sjAnalytics = {
    unregisterForSession(key) {
      calls.push({ kind: "unregister_for_session", key });
    },
    register(props) {
      calls.push({ kind: "register", props });
    },
    identify(id) {
      calls.push({ kind: "identify", id });
    },
    capture(event, props) {
      calls.push({ kind: "capture", event, props });
    },
  };
  loadedScript.onload();

  expect(calls).toEqual([
    { kind: "unregister_for_session", key: "guild_id" },
    {
      kind: "register",
      props: {
        site_key: "scout-beta",
        site_hostname: "beta.scout-for-lol.com",
      },
    },
    {
      kind: "capture",
      event: "get_started_click",
      props: { cta_location: "home_hero" },
    },
  ]);
});

test("preserves anonymous distinct id when visitor is signed out and not previously identified", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    localStorageInitial: {
      _sj_aid: "anon-visitor-1",
    },
    sessionStorageInitial: {
      _sj_sprops: JSON.stringify({ guild_id: "999", keep: "yes" }),
    },
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ctx.localStorage.getItem("_sj_aid")).toBe("anon-visitor-1");
  expect(JSON.parse(ctx.sessionStorage.getItem("_sj_sprops"))).toEqual({
    keep: "yes",
  });
  expect(ctx.insertedScripts).toHaveLength(1);
});

test("identifies signed-in user after resetting a different persisted account", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: {
      result: { data: { user: { analyticsUserId: "user-b" } } },
    },
    localStorageInitial: {
      _sj_aid: "user-a",
      _sj_identified: "1",
    },
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ctx.localStorage.getItem("_sj_aid")).toBeNull();
  expect(ctx.insertedScripts).toHaveLength(1);

  const identified = [];
  ctx.window.sjAnalytics = {
    unregisterForSession() {},
    register() {},
    identify(id) {
      identified.push(id);
    },
    capture() {},
  };
  ctx.insertedScripts[0].onload();
  expect(identified).toEqual(["user-b"]);
});

test("skips fetching session and loading t.js when DNT or GPC is enabled", async () => {
  const dntCtx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    navigator: { doNotTrack: "1" },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(dntCtx.fetchCalls).toHaveLength(0);
  expect(dntCtx.insertedScripts).toHaveLength(0);

  const gpcCtx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    navigator: { globalPrivacyControl: true },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(gpcCtx.fetchCalls).toHaveLength(0);
  expect(gpcCtx.insertedScripts).toHaveLength(0);
});

test("clears ambiguous cookie-only _sj_aid before identifying a signed-in user", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: {
      result: { data: { user: { analyticsUserId: "user-b" } } },
    },
    localStorageInitial: {},
    cookie: "_sj_aid=user-a",
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ctx.document.cookie).toContain("_sj_aid=;");
  expect(ctx.insertedScripts).toHaveLength(1);
});

test("captures sanitized first-touch entry attribution for ChatGPT and UTMs into both storages", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    referrer: "https://chatgpt.com/c/private-thread-id",
    search:
      "?utm_source=ChatGPT&utm_medium=ai_search&utm_campaign=Launch_2026&gclid=secret",
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  const sessionRecord = JSON.parse(
    ctx.sessionStorage.getItem("scout_entry_attribution"),
  );
  const localRecord = JSON.parse(
    ctx.localStorage.getItem("scout_entry_attribution"),
  );
  expect(sessionRecord).toEqual({
    entryReferrerDomain: "chatgpt.com",
    utmSource: "chatgpt",
    utmMedium: "ai_search",
    utmCampaign: "launch_2026",
    observedAt: expect.any(Number),
    owner: null,
  });
  expect(localRecord).toEqual(sessionRecord);
  expect(JSON.stringify(sessionRecord)).not.toContain("private-thread-id");
  expect(JSON.stringify(sessionRecord)).not.toContain("secret");
});

test("ignores discord.com and same-site referrers and preserves existing first-touch attribution", async () => {
  const existing = {
    entryReferrerDomain: "google.com",
    observedAt: Date.now() - 10_000,
    owner: null,
  };
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    referrer: "https://discord.com/oauth2/authorize",
    sessionStorageInitial: {
      scout_entry_attribution: JSON.stringify(existing),
    },
  });

  await ctx.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(
    JSON.parse(ctx.sessionStorage.getItem("scout_entry_attribution")),
  ).toEqual(existing);

  const discordOnly = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    referrer: "https://discord.com/channels/123",
  });
  await discordOnly.fetchDone;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(
    discordOnly.sessionStorage.getItem("scout_entry_attribution"),
  ).toBeNull();
  expect(
    discordOnly.localStorage.getItem("scout_entry_attribution"),
  ).toBeNull();
});

test("clears scout_entry_attribution from both storages when DNT or GPC is set", async () => {
  const ctx = await runBootstrap({
    dataset: DEFAULT_DATASET,
    sessionPayload: { result: { data: { user: null } } },
    navigator: { globalPrivacyControl: true },
    sessionStorageInitial: { scout_entry_attribution: "old" },
    localStorageInitial: { scout_entry_attribution: "old" },
  });

  expect(ctx.sessionStorage.getItem("scout_entry_attribution")).toBeNull();
  expect(ctx.localStorage.getItem("scout_entry_attribution")).toBeNull();
});
