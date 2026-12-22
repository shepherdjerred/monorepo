import type {
  BrowserEvent,
  DoctorReport,
  FleetHostSummary,
  FleetOverview,
} from "@shepherdjerred/browser/fleet-contract";
import { z } from "zod";

import type { ServerModule } from "#server/platform/module";

import { createBrowserServerModule } from "./server.ts";

const NOW_ISO = "2026-12-22T20:00:00.000Z";
const EXTENSIONS = [
  {
    id: "ublock-origin-lite",
    version: "2026.1204.2038",
    installed: true,
    path: "/opt/browser-extensions/ublock-origin-lite",
  },
  {
    id: "anticaptcha",
    version: "0.83",
    installed: true,
    path: "/opt/browser-extensions/anticaptcha",
  },
];

type MutableFixtureState = {
  hosts: FleetHostSummary[];
  recentEvents: BrowserEvent[];
};

function fixtureSession(options: {
  readonly id: string;
  readonly scope: FleetHostSummary["sessions"][number]["scope"];
  readonly agentId: string | null;
  readonly worktree?: string | null;
  readonly tabIds: string[];
}): FleetHostSummary["sessions"][number] {
  return {
    id: options.id,
    scope: options.scope,
    agentId: options.agentId,
    worktree: options.worktree ?? null,
    engine: "chromium",
    mode: "ephemeral-pool",
    profileName: null,
    headed: false,
    extensionsLoaded: [],
    tabIds: options.tabIds,
    createdAt: "2026-12-22T19:50:00.000Z",
    lastActiveAt: NOW_ISO,
    expiresAt: "2026-12-22T20:29:10.000Z",
  };
}

function fixtureTab(options: {
  readonly id: string;
  readonly sessionId: string;
  readonly url: string;
  readonly title: string;
  readonly profileName?: string | null;
}): FleetHostSummary["tabs"][number] {
  return {
    id: options.id,
    sessionId: options.sessionId,
    profileName: options.profileName ?? null,
    url: options.url,
    title: options.title,
    activeFrameUrl: null,
    createdAt: "2026-12-22T19:50:00.000Z",
    lastActiveAt: NOW_ISO,
  };
}

function createClusterHost(): FleetHostSummary {
  return {
    host: "browser-cluster",
    kind: "cluster",
    platform: "linux",
    online: true,
    stale: false,
    chromiumVersion: "158.0.8127.107",
    sharedPoolRunning: true,
    extensions: EXTENSIONS,
    sessions: [
      fixtureSession({
        id: "sess-streambot-01",
        scope: "streambot",
        agentId: null,
        tabIds: ["tab-cluster-1"],
      }),
      fixtureSession({
        id: "sess-promo-02",
        scope: "temporal",
        agentId: "temporal:promotion-worker",
        tabIds: ["tab-cluster-2"],
      }),
    ],
    profiles: [
      {
        name: "default",
        path: "/data/profiles/default",
        running: true,
        headed: false,
        sessionId: "sess-default-profile",
        extensionsLoaded: ["ublock-origin-lite", "anticaptcha"],
        tabCount: 1,
        lastActiveAt: "2026-12-22T19:57:00.000Z",
      },
    ],
    tabs: [
      fixtureTab({
        id: "tab-cluster-1",
        sessionId: "sess-streambot-01",
        url: "https://watch.example.test/live/match-42",
        title: "Live Match Player",
      }),
      fixtureTab({
        id: "tab-cluster-2",
        sessionId: "sess-promo-02",
        url: "https://old.reddit.com/r/homelab/",
        title: "r/homelab",
      }),
      fixtureTab({
        id: "tab-cluster-3",
        sessionId: "sess-default-profile",
        url: "https://subhd.tv/search/dune",
        title: "SubHD Search",
        profileName: "default",
      }),
    ],
    lastSeenAt: NOW_ISO,
  };
}

function createWorkstationHosts(): FleetHostSummary[] {
  return [
    {
      host: "macbook",
      kind: "workstation",
      platform: "darwin",
      online: true,
      stale: false,
      chromiumVersion: "158.0.8127.107",
      sharedPoolRunning: true,
      extensions: EXTENSIONS,
      sessions: [
        fixtureSession({
          id: "sess-macbook-ui",
          scope: "local",
          agentId: "claude-code:sess-hub-01",
          worktree: "research-pinchtab-online",
          tabIds: ["tab-macbook-1"],
        }),
      ],
      profiles: [
        {
          name: "google-signin",
          path: "/Users/jerred/.toolkit/browser/profiles/google-signin",
          running: false,
          headed: true,
          sessionId: null,
          extensionsLoaded: [],
          tabCount: 0,
          lastActiveAt: "2026-12-21T16:12:00.000Z",
        },
      ],
      tabs: [
        fixtureTab({
          id: "tab-macbook-1",
          sessionId: "sess-macbook-ui",
          url: "http://127.0.0.1:7342/browsers",
          title: "Browsers · Hub",
        }),
      ],
      lastSeenAt: NOW_ISO,
    },
    {
      host: "karpathy",
      kind: "workstation",
      platform: "linux",
      online: true,
      stale: false,
      chromiumVersion: "158.0.8127.107",
      sharedPoolRunning: true,
      extensions: EXTENSIONS,
      sessions: [
        fixtureSession({
          id: "sess-karpathy-e2e",
          scope: "local",
          agentId: "codex:karpathy-worker-4",
          worktree: "stocks-refresh",
          tabIds: ["tab-karpathy-1"],
        }),
      ],
      profiles: [],
      tabs: [
        fixtureTab({
          id: "tab-karpathy-1",
          sessionId: "sess-karpathy-e2e",
          url: "http://127.0.0.1:4321/",
          title: "stocks.sjer.red",
        }),
      ],
      lastSeenAt: NOW_ISO,
    },
    {
      host: "desktop",
      kind: "workstation",
      platform: "win32",
      online: false,
      stale: true,
      chromiumVersion: "158.0.8127.107",
      sharedPoolRunning: false,
      extensions: EXTENSIONS,
      sessions: [],
      profiles: [],
      tabs: [],
      lastSeenAt: "2026-12-22T18:10:00.000Z",
    },
  ];
}

function createInitialState(): MutableFixtureState {
  return {
    hosts: [createClusterHost(), ...createWorkstationHosts()],
    recentEvents: [
      {
        id: "evt-1",
        timestamp: "2026-12-22T19:58:42.000Z",
        kind: "idpi_warning",
        host: "browser-cluster",
        sessionId: "sess-promo-02",
        profileName: null,
        agentId: "temporal:promotion-worker",
        url: "https://old.reddit.com/r/homelab/",
        detail:
          "Flagged untrusted prompt-injection pattern in page text (warn)",
      },
      {
        id: "evt-2",
        timestamp: "2026-12-22T19:54:00.000Z",
        kind: "session_created",
        host: "macbook",
        sessionId: "sess-macbook-ui",
        profileName: null,
        agentId: "claude-code:sess-hub-01",
        url: null,
        detail: "Created isolated BrowserContext (dark, 1280x800)",
      },
      {
        id: "evt-3",
        timestamp: "2026-12-22T14:00:02.000Z",
        kind: "doctor_run",
        host: "browser-cluster",
        sessionId: null,
        profileName: null,
        agentId: null,
        url: null,
        detail: "All 4 doctor checks passed (Xvfb :99, uBOL + AntiCaptcha)",
      },
    ],
  };
}

const InputRecordSchema = z.record(z.string(), z.unknown());

function revokeSessionInState(
  state: MutableFixtureState,
  sessionId: string,
): boolean {
  for (const host of state.hosts) {
    host.sessions = host.sessions.filter((s) => s.id !== sessionId);
    host.tabs = host.tabs.filter((t) => t.sessionId !== sessionId);
  }
  return true;
}

function closeTabInState(state: MutableFixtureState, tabId: string): boolean {
  for (const host of state.hosts) {
    host.tabs = host.tabs.filter((t) => t.id !== tabId);
  }
  return true;
}

function toggleProfileInState(
  state: MutableFixtureState,
  name: string,
  running: boolean,
): boolean {
  for (const host of state.hosts) {
    for (const profile of host.profiles) {
      if (profile.name === name) {
        profile.running = running;
      }
    }
  }
  return true;
}

function fixtureDoctorReport(): DoctorReport {
  return {
    ok: true,
    host: "browser-cluster",
    platform: "linux",
    runtime: "bun 1.4.5",
    chromiumPath: "/ms-playwright/chromium-1208/chrome-linux/chrome",
    chromiumVersion: "158.0.8127.107",
    extensions: EXTENSIONS,
    checks: [
      {
        name: "chromium",
        ok: true,
        detail: "Chrome for Testing 158.0.8127.107",
      },
      {
        name: "extensions",
        ok: true,
        detail: "ublock-origin-lite, anticaptcha",
      },
      { name: "stealth", ok: true, detail: "webdriver=false, ariaSnapshot=ok" },
      { name: "xvfb", ok: true, detail: "DISPLAY=:99 active" },
    ],
    checkedAt: NOW_ISO,
  };
}

function applyFixtureProcedure(
  state: MutableFixtureState,
  procedure: string,
  input: unknown,
): unknown {
  if (procedure === "fleet.overview") {
    const overview: FleetOverview = {
      generatedAt: NOW_ISO,
      hosts: state.hosts,
      recentEvents: state.recentEvents,
    };
    return overview;
  }
  if (procedure === "sessions.revoke") {
    const { sessionId } = z.object({ sessionId: z.string() }).parse(input);
    return revokeSessionInState(state, sessionId);
  }
  if (procedure === "tabs.close") {
    const { tabId } = z.object({ tabId: z.string() }).parse(input);
    return closeTabInState(state, tabId);
  }
  if (procedure === "profiles.start") {
    const { name } = z.object({ name: z.string() }).parse(input);
    toggleProfileInState(state, name, true);
    return { name, running: true };
  }
  if (procedure === "profiles.stop") {
    const { name } = z.object({ name: z.string() }).parse(input);
    return toggleProfileInState(state, name, false);
  }
  if (procedure === "doctor") return fixtureDoctorReport();
  if (procedure === "reap") return [];
  return { ok: true };
}

export function createFixtureBrowserServerModule(): ServerModule {
  const state = createInitialState();
  return createBrowserServerModule({
    origin: "http://browser.fixture.local",
    token: "fixture-browser-hub-token",
    authorize: () => Promise.resolve(null),
    fetch: (url, init) => {
      if (url.pathname === "/healthz") {
        return Promise.resolve(Response.json({ ok: true }));
      }
      const procedures = url.pathname.slice("/trpc/".length).split(",");
      const isBatch = url.searchParams.get("batch") === "1";
      const rawInput =
        init.method === "POST"
          ? typeof init.body === "string"
            ? init.body
            : "{}"
          : (url.searchParams.get("input") ?? "{}");
      const parsed: unknown = JSON.parse(rawInput);
      const batchInputs = isBatch
        ? InputRecordSchema.safeParse(parsed).data
        : undefined;
      const results = procedures.map((proc, index) => {
        const procInput =
          batchInputs === undefined ? parsed : batchInputs[String(index)];
        return {
          result: { data: applyFixtureProcedure(state, proc, procInput) },
        };
      });
      return Promise.resolve(Response.json(isBatch ? results : results[0]));
    },
  });
}
