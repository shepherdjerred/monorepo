import {
  trpcErrorCode,
  trpcErrorMessage,
} from "@shepherdjerred/console-client";
import { renderWithRouter } from "@shepherdjerred/console-client/testing";
import { TRPCClientError } from "@trpc/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createThemeStore,
  formatRelative,
  type ThemeEnvironment,
} from "@shepherdjerred/console-ui";
import {
  buildProjectDsn,
  type IssueDetail,
  type IssueListItem,
  type OverviewResponse,
  type ProjectSummary,
  type ReleaseItem,
} from "#shared/contract.ts";
import type { EventDetail, EventListItem } from "#shared/event-contract.ts";
import { trackerIssueRoute } from "#test-support/tracker-issue-route.ts";
import { groupStackFrames, issueSeverity, trackerIssueUrl } from "./format.ts";
import { IssueDetailView } from "./issue-detail-view.tsx";
import { IssuesInboxView } from "./issues-table.tsx";
import { OverviewView } from "./overview-page.tsx";
import { ProjectsView } from "./projects-page.tsx";
import { ReleasesView } from "./releases-page.tsx";
import { loadIssueSections } from "./palette-model.ts";
import { ErrorsShell } from "./shell.tsx";
import { createErrorsTRPCClient } from "./trpc.ts";

const noop = (): void => {
  // Static render tests do not invoke interactive callbacks.
};

const NOW_MS = Date.parse("2026-11-25T02:30:00Z");

function createTestTheme() {
  const env: ThemeEnvironment = {
    storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
    darkQuery: { matches: false, addEventListener: noop },
    root: { dataset: {} },
    onStorage: noop,
  };
  return createThemeStore("ops-theme", env);
}

const PROJECTS: readonly ProjectSummary[] = [
  {
    id: 1,
    slug: "scout-web",
    name: "Scout Web",
    publicKey: "abc123def456",
    dsn: buildProjectDsn("abc123def456", 1),
    legacyDsn: "https://abc123def456@bugsink.sjer.red/1",
    digestedEventCount: 1420,
    storedEventCount: 50,
    unresolvedCount: 4,
    regressedCount: 1,
    mutedCount: 2,
    activeIssues7d: 3,
    alertOnNewIssue: true,
    alertOnRegression: true,
    retentionMaxEvents: 50,
    createdAt: "2026-10-01T00:00:00Z",
  },
  {
    id: 2,
    slug: "golink",
    name: "Go links",
    publicKey: "999888777666",
    dsn: buildProjectDsn("999888777666", 2),
    legacyDsn: "https://999888777666@bugsink.sjer.red/2",
    digestedEventCount: 12,
    storedEventCount: 12,
    unresolvedCount: 0,
    regressedCount: 0,
    mutedCount: 0,
    activeIssues7d: 0,
    alertOnNewIssue: true,
    alertOnRegression: false,
    retentionMaxEvents: 25,
    createdAt: "2026-10-05T00:00:00Z",
  },
];

const ATTENTION_ISSUE: IssueListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  identifier: "ERR-42",
  projectId: 1,
  projectSlug: "scout-web",
  projectName: "Scout Web",
  primaryFingerprint: "fp-match-loader-null",
  type: "TypeError",
  value: "Cannot read properties of null (reading 'puuid')",
  transaction: "GET /api/matches/:id",
  level: "error",
  state: "OPEN",
  resolvedInRelease: null,
  regressedCount: 2,
  digestedEventCount: 18,
  storedEventCount: 2,
  firstSeen: "2026-11-24T12:00:00Z",
  lastSeen: "2026-11-25T02:25:00Z",
  lastRelease: "scout@2026.11.24",
  trackerIssueIdentifier: "AI-412",
  revision: 3,
};

const SECOND_ISSUE: IssueListItem = {
  id: "22222222-2222-4222-8222-222222222222",
  identifier: "ERR-43",
  projectId: 1,
  projectSlug: "scout-web",
  projectName: "Scout Web",
  primaryFingerprint: "fp-rate-limit-warn",
  type: "RateLimitWarning",
  value: "Riot upstream 429 retry scheduled",
  transaction: "riot.fetchSummoner",
  level: "warning",
  state: "OPEN",
  resolvedInRelease: null,
  regressedCount: 0,
  digestedEventCount: 5,
  storedEventCount: 5,
  firstSeen: "2026-11-25T01:00:00Z",
  lastSeen: "2026-11-25T02:00:00Z",
  lastRelease: null,
  trackerIssueIdentifier: null,
  revision: 1,
};

const SAMPLE_EVENT: EventDetail = {
  id: "33333333-3333-4333-8333-333333333333",
  eventId: "9f8e7d6c5b4a32109f8e7d6c5b4a3210",
  issueId: ATTENTION_ISSUE.id,
  projectId: 1,
  timestamp: "2026-11-25T02:25:00Z",
  ingestedAt: "2026-11-25T02:25:01Z",
  release: "scout@2026.11.24",
  environment: "production",
  platform: "javascript",
  level: "error",
  transaction: "GET /api/matches/:id",
  stacktraceMd:
    "TypeError: Cannot read properties of null (reading 'puuid')\n  at loadMatch (src/matches/loader.ts:42:15)",
  requestLine: "GET /api/matches/:id",
  operation: "load-match",
  links: [
    {
      kind: "trace",
      label: "Trace",
      url: "https://grafana.tailnet-1a49.ts.net/explore?panes=trace",
    },
  ],
  exceptions: [
    {
      type: "UpstreamError",
      value: "Riot answered 503",
      mechanismType: "chained",
      handled: true,
      frames: [],
    },
    {
      type: "TypeError",
      value: "Cannot read properties of null (reading 'puuid')",
      mechanismType: "onerror",
      handled: false,
      frames: [
        {
          filename: "node_modules/hono/dist/compose.js",
          module: "hono",
          function: "dispatch",
          lineno: 28,
          colno: 11,
          inApp: false,
          preContext: [],
          contextLine: null,
          postContext: [],
          vars: null,
        },
        {
          filename: "node_modules/hono/dist/router.js",
          module: "hono",
          function: "matchRoute",
          lineno: 94,
          colno: 5,
          inApp: false,
          preContext: [],
          contextLine: null,
          postContext: [],
          vars: null,
        },
        {
          filename: "src/matches/loader.ts",
          module: "matches/loader",
          function: "loadMatch",
          lineno: 42,
          colno: 15,
          inApp: true,
          preContext: [
            "export async function loadMatch(id: string) {",
            "  const participant = await findParticipant(id);",
          ],
          contextLine: "  return participant.puuid;",
          postContext: ["}"],
          vars: { id: "NA1_5123456789" },
        },
      ],
    },
  ],
  breadcrumbs: [
    {
      timestamp: "2026-11-25T02:24:59Z",
      type: "http",
      category: "fetch",
      level: "info",
      message:
        "GET https://americas.api.riotgames.com/lol/match/v5/matches/NA1_5123456789",
      data: { status_code: 200 },
    },
  ],
  tags: {
    region: "na1",
    runtime: "bun",
  },
  contexts: {
    os: { name: "Linux", version: "6.12" },
  },
  request: {
    method: "GET",
    url: "https://scout.sjer.red/api/matches/NA1_5123456789",
  },
  sdk: {
    name: "sentry.javascript.bun",
    version: "11.16.0",
  },
  rawData: {
    event_id: "9f8e7d6c5b4a32109f8e7d6c5b4a3210",
    level: "error",
  },
};

const SAMPLE_ISSUE_DETAIL: IssueDetail = {
  ...ATTENTION_ISSUE,
  fingerprints: ["fp-match-loader-null"],
  latestEvent: SAMPLE_EVENT,
};

const SAMPLE_EVENTS_LIST: readonly EventListItem[] = [
  SAMPLE_EVENT,
  {
    id: "44444444-4444-4444-8444-444444444444",
    eventId: "1234567890abcdef1234567890abcdef",
    issueId: ATTENTION_ISSUE.id,
    projectId: 1,
    timestamp: "2026-11-24T12:00:00Z",
    ingestedAt: "2026-11-24T12:00:01Z",
    release: "scout@2026.11.23",
    environment: "production",
    platform: "javascript",
    level: "error",
    transaction: "GET /api/matches/:id",
  },
];

describe("Shell navigation & responsive top bar", () => {
  test("renders Triage and Projects groups with exact active route and counts", () => {
    const theme = createTestTheme();
    const html = renderWithRouter(
      <ErrorsShell
        projects={PROJECTS}
        totalUnresolved={4}
        totalRegressed={1}
        theme={theme}
      >
        <main id="main" />
      </ErrorsShell>,
      { url: "/issues?tab=regressed" },
    );

    expect(html).toContain("Errors");
    expect(html).toContain('aria-label="Platform consoles"');
    expect(html).toContain('aria-keyshortcuts="Meta+K Control+K"');
    expect(html).toContain(">Triage</p>");
    expect(html).toContain(">Projects</p>");
    expect(html).toContain(
      '<span class="ui-nav-text">Unresolved</span><span class="ui-nav-count">4</span>',
    );
    expect(html).toContain(
      '<span class="ui-nav-text">Regressed</span><span class="ui-nav-count">1</span>',
    );
    expect(html).toContain(
      '<span class="ui-nav-text">Scout Web</span><span class="ui-nav-count">4</span>',
    );
    expect(html).toContain(
      '<span class="ui-nav-text">Go links</span><span class="ui-nav-count">0</span>',
    );
    const primaryNavMatch =
      /<nav[^>]*aria-label="Primary"[^>]*>[\s\S]*?<\/nav>/u.exec(html);
    expect(primaryNavMatch?.[0].match(/aria-current="page"/gu)).toHaveLength(1);
    expect(html).toMatch(
      /href="\/issues\?tab=regressed"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/issues\?tab=regressed"/u,
    );
    expect(html).toContain('aria-label="Theme: system. Switch to light."');
  });

  test("the phone bar does not mount a duplicate Primary navigation landmark while closed", () => {
    const theme = createTestTheme();
    const html = renderWithRouter(
      <ErrorsShell projects={PROJECTS} totalUnresolved={4} theme={theme}>
        <main id="main" />
      </ErrorsShell>,
      { url: "/" },
    );
    expect(html).toContain('<header class="ui-topbar">');
    expect(html).toContain('aria-label="Open navigation"');
    expect(html.match(/aria-label="Primary"/gu)).toHaveLength(1);
  });
});

describe("OverviewView", () => {
  test("renders headline figures, Needs attention issues with AI chip, and Projects table", () => {
    const overview: OverviewResponse = {
      viewer: { login: "jerred", displayName: "Jerred" },
      totalUnresolved: 4,
      totalRegressed: 1,
      activeIssues7d: 3,
      events24h: 29,
      totalDigestedEvents: 1432,
      totalStoredEvents: 62,
      projects: [...PROJECTS],
      attentionIssues: [ATTENTION_ISSUE],
    };

    const html = renderWithRouter(
      <OverviewView overview={overview} onRefresh={noop} nowMs={NOW_MS} />,
    );

    expect(html).toContain(
      '<h1 class="ui-header-title" id="main-heading" tabindex="-1">Errors</h1>',
    );
    expect(html).toContain("Jerred");
    expect(html).toContain('data-sev="warning"');
    expect(html).toContain('data-sev="error"');
    expect(html).toContain("Needs attention");
    expect(html).toContain("ERR-42");
    expect(html).toContain('href="/issues/ERR-42"');
    expect(html).toContain("TypeError");
    expect(html).toContain("Cannot read properties of null");
    expect(html).toContain("scout@2026.11.24");
    expect(html).toContain("AI-412");
    expect(html).toContain(trackerIssueUrl("AI-412"));
    expect(html).toContain("5m ago");
    expect(html).toContain("Scout Web");
    expect(html).toContain("1,420");
    expect(html).toContain('class="ui-zero">0<');
  });
});

describe("IssuesInboxView", () => {
  test("renders filter tabs, project DSN chip, contextual bulk controls, and Load more", () => {
    const project = PROJECTS[0];
    if (project === undefined) {
      throw new Error("Missing fixture project");
    }
    const html = renderWithRouter(
      <IssuesInboxView
        title={project.name}
        tab="unresolved"
        query="puuid"
        sort="events"
        projectFilter="scout-web"
        lockedProjectSlug="scout-web"
        projectSummary={project}
        projects={PROJECTS}
        items={[ATTENTION_ISSUE, SECOND_ISSUE]}
        selectedIds={new Set([ATTENTION_ISSUE.id])}
        hasNextPage
        nowMs={NOW_MS}
        onTabChange={noop}
        onQueryChange={noop}
        onProjectFilterChange={noop}
        onSortChange={noop}
        onSelectionChange={noop}
        onBulkState={noop}
        onLoadMore={noop}
        onRefresh={noop}
      />,
      { url: "/projects/scout-web" },
    );

    expect(html).toContain(
      '<h1 class="ui-header-title" id="main-heading" tabindex="-1">Scout Web</h1>',
    );
    expect(html).toContain('role="radiogroup" aria-label="Filter issues"');
    expect(html).toContain("https://abc123def456@logging.sjer.red/1");
    expect(html).toContain("Copy DSN");
    expect(html).toContain("1 selected");
    expect(html).toContain('aria-label="Bulk actions"');
    expect(html).toContain(">Resolve<");
    expect(html).toContain(">Next release<");
    expect(html).toContain(">Mute<");
    expect(html).toContain(">Reopen<");
    expect(html).toContain("Clear selection");
    expect(html).toContain(">Load more<");
    expect(html).toContain("AI-412");
  });
});

function renderSample(event: EventDetail): string {
  return renderWithRouter(
    <IssueDetailView
      issue={SAMPLE_ISSUE_DETAIL}
      activeEvent={event}
      events={SAMPLE_EVENTS_LIST}
      nowMs={NOW_MS}
      onUpdateState={noop}
      onOpenCreateTrackerDialog={noop}
    />,
  );
}

describe("IssueDetailView & stacktrace grouping", () => {
  test("groups consecutive vendor frames and expands in-app frames with context, vars, tags, breadcrumbs, and Tracker link", () => {
    const groups = groupStackFrames(SAMPLE_EVENT.exceptions[1]?.frames ?? []);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.kind).toBe("vendor");
    if (groups[0]?.kind === "vendor") {
      expect(groups[0].frames).toHaveLength(2);
    }
    expect(groups[1]?.kind).toBe("app");

    const html = renderWithRouter(
      <IssueDetailView
        issue={SAMPLE_ISSUE_DETAIL}
        activeEvent={SAMPLE_EVENT}
        events={SAMPLE_EVENTS_LIST}
        nowMs={NOW_MS}
        onUpdateState={noop}
        onOpenCreateTrackerDialog={noop}
      />,
      { url: `/issues/${SAMPLE_ISSUE_DETAIL.id}` },
    );

    expect(html).toContain("Scout Web</a>");
    expect(html).toContain("ERR-42");
    expect(html).toContain("Open AI-412 ↗");
    expect(html).toContain("https://tracker.tailnet-1a49.ts.net/issues/AI-412");
    expect(html).toContain("Copy Markdown");
    expect(html).toContain("2 stored / 18 total");
    expect(html).toContain("fp-match-loader-null");
    expect(html).toContain("Event 9f8e7d6c");
    expect(html).toContain(
      "/issues/ERR-42/events/44444444-4444-4444-8444-444444444444",
    );
    expect(html).toContain(
      '<span class="ui-disclosure-title">2 vendor frames</span>',
    );
    expect(html).toContain("src/matches/loader.ts:42:15");
    expect(html).toContain("return participant.puuid;");
    expect(html).toContain("Local variables");
    expect(html).toContain("NA1_5123456789");
    expect(html).toContain("Breadcrumbs");
    expect(html).toContain("Raw Event JSON");
  });

  test("reads the cause chain from the thrown error down", () => {
    const html = renderSample(SAMPLE_EVENT);
    const thrown = html.indexOf("<strong>TypeError</strong>");
    const cause = html.indexOf("Caused by");
    expect(thrown).toBeGreaterThan(-1);
    expect(cause).toBeGreaterThan(thrown);
    expect(html.indexOf("<strong>UpstreamError</strong>")).toBeGreaterThan(
      cause,
    );
    expect(html.match(/Caused by/gu)).toHaveLength(1);
  });

  test("shows the request, operation, tags and context, and links the trace", () => {
    const html = renderSample(SAMPLE_EVENT);
    expect(html).toContain("GET /api/matches/:id");
    expect(html).toContain("load-match");
    expect(html).toContain(
      'href="https://grafana.tailnet-1a49.ts.net/explore?panes=trace" target="_blank" rel="noreferrer"',
    );
    expect(html).toContain('region<b class="ui-chip-value">na1</b>');
    expect(html).toContain('aria-label="Context os"');

    const bare = renderSample({
      ...SAMPLE_EVENT,
      requestLine: null,
      operation: null,
      links: [],
    });
    for (const label of ["Related", "Request</dt>", "Operation</dt>"])
      expect(bare).not.toContain(label);
  });

  test("offers Create AI Issue when issue is not yet linked to Tracker", () => {
    const unlinked: IssueDetail = {
      ...SAMPLE_ISSUE_DETAIL,
      trackerIssueIdentifier: null,
    };
    const html = renderWithRouter(
      <IssueDetailView
        issue={unlinked}
        activeEvent={SAMPLE_EVENT}
        events={SAMPLE_EVENTS_LIST}
        nowMs={NOW_MS}
        onUpdateState={noop}
        onOpenCreateTrackerDialog={noop}
      />,
    );
    expect(html).toContain("Create AI Issue");
    expect(html).not.toContain("Open AI-");
  });

  test("renders Mentioned in backlinks with EntityChip, RichText, and unavailable warnings", () => {
    const populated = renderWithRouter(
      <IssueDetailView
        issue={SAMPLE_ISSUE_DETAIL}
        activeEvent={SAMPLE_EVENT}
        events={SAMPLE_EVENTS_LIST}
        mentions={{
          ref: "ERR-42",
          items: [
            {
              identifier: "AI-412",
              kind: "tracker-issue",
              title: "Fix match loader null dereference",
              status: "In Progress",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-412",
              reasons: ["mention"],
              snippet: "Investigated alongside INC-9",
              updatedAt: "2026-12-29T10:00:00.000Z",
            },
          ],
          sources: [
            { source: "tracker-issues", status: "ok" },
            {
              source: "incidents",
              status: "unavailable",
              error: "Timed out after 2500ms",
            },
          ],
        }}
        nowMs={NOW_MS}
        onUpdateState={noop}
        onOpenCreateTrackerDialog={noop}
      />,
    );
    expect(populated).toContain("Mentioned in");
    expect(populated).toContain("Issue AI-412");
    expect(populated).toContain("Fix match loader null dereference");
    expect(populated).toContain("INC-9");
    expect(populated).toContain("Partial results");
    expect(populated).toContain("incidents (Timed out after 2500ms)");

    const unavailableEmpty = renderWithRouter(
      <IssueDetailView
        issue={SAMPLE_ISSUE_DETAIL}
        activeEvent={SAMPLE_EVENT}
        events={SAMPLE_EVENTS_LIST}
        mentions={{
          ref: "ERR-42",
          items: [],
          sources: [
            {
              source: "tracker",
              status: "unavailable",
              error: "HTTP 503 from tracker",
            },
          ],
        }}
        nowMs={NOW_MS}
        onUpdateState={noop}
        onOpenCreateTrackerDialog={noop}
      />,
    );
    expect(unavailableEmpty).toContain("tracker (HTTP 503 from tracker)");
    expect(unavailableEmpty).not.toContain("Not mentioned elsewhere yet.");
  });
});

describe("ProjectsView & ReleasesView", () => {
  test("renders Projects DSN table with copy button, alert policy checkboxes, and retention select", () => {
    const html = renderWithRouter(
      <ProjectsView
        projects={PROJECTS}
        onUpdateProject={noop}
        onOpenCreateDialog={noop}
        onRefresh={noop}
      />,
    );

    expect(html).toContain("Projects &amp; DSNs");
    expect(html).toContain("New project");
    expect(html).toContain("https://abc123def456@logging.sjer.red/1");
    expect(html).toContain("https://999888777666@logging.sjer.red/2");
    expect(html).toContain('aria-label="Copy DSN for Scout Web"');
    expect(html).toContain("ui-copy");
    expect(html).toContain("New issue");
    expect(html).toContain("Regression");
    expect(html).toContain('aria-label="Retention max events for Scout Web"');
  });

  test("renders Releases table with project filter and release links", () => {
    const releases: readonly ReleaseItem[] = [
      {
        id: "55555555-5555-4555-8555-555555555555",
        projectId: 1,
        projectSlug: "scout-web",
        version: "scout@2026.11.24",
        releasedAt: "2026-11-24T20:00:00Z",
      },
    ];
    const html = renderWithRouter(
      <ReleasesView
        releases={releases}
        projects={PROJECTS}
        projectFilter="scout-web"
        nowMs={NOW_MS}
        onProjectFilterChange={noop}
        onRefresh={noop}
      />,
    );

    expect(html).toContain(
      '<h1 class="ui-header-title" id="main-heading" tabindex="-1">Releases</h1>',
    );
    expect(html).toContain("scout@2026.11.24");
    expect(html).toContain("6h ago");
  });
});

/** One tRPC procedure's successful answer, as `httpBatchLink` reads it. */
function reply(data: unknown): Response {
  return Response.json([{ result: { data } }]);
}

describe("Typed API client & format helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("Tracker links open Tracker's declared issue route", async () => {
    expect(new URL(trackerIssueUrl("AI-412")).pathname).toBe(
      await trackerIssueRoute("AI-412"),
    );
  });

  test("maps severities and relative ages accurately", () => {
    expect(issueSeverity(ATTENTION_ISSUE)).toBe("error");
    expect(issueSeverity(SECOND_ISSUE)).toBe("warning");
    expect(
      issueSeverity({ state: "MUTED", regressedCount: 2, level: "fatal" }),
    ).toBe("unknown");
    expect(
      issueSeverity({ state: "RESOLVED", regressedCount: 0, level: "error" }),
    ).toBe("ok");
    expect(formatRelative("2026-11-25T02:29:40Z", NOW_MS)).toBe("just now");
    expect(formatRelative("2026-11-23T02:30:00Z", NOW_MS)).toBe("2d ago");
  });

  test("calls the tRPC procedures with typed input and surfaces server errors", async () => {
    const requests: { method: string; path: string; input: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const url = new URL(raw, "http://errors.local");
      const method = init?.method ?? "GET";
      const batch: unknown = JSON.parse(
        method === "GET"
          ? (url.searchParams.get("input") ?? "{}")
          : typeof init?.body === "string"
            ? init.body
            : "{}",
      );
      requests.push({ method, path: url.pathname, input: batch });
      switch (url.pathname) {
        case "/trpc/issues.list": {
          return reply({ items: [ATTENTION_ISSUE], nextCursor: "cur-2" });
        }
        case "/trpc/issues.updateState": {
          return reply(SAMPLE_ISSUE_DETAIL);
        }
        case "/trpc/issues.bulkUpdate": {
          return reply({ updatedCount: 1, items: [ATTENTION_ISSUE] });
        }
        case "/trpc/issues.createTrackerIssue": {
          return reply({
            trackerIssueIdentifier: "AI-500",
            trackerUrl: "https://tracker.tailnet-1a49.ts.net/issues/AI-500",
            created: true,
            issue: { ...ATTENTION_ISSUE, trackerIssueIdentifier: "AI-500" },
          });
        }
        default: {
          return Response.json(
            [
              {
                error: {
                  message: "Upstream unavailable",
                  code: -32_603,
                  data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 },
                },
              },
            ],
            { status: 503 },
          );
        }
      }
    });
    const client = createErrorsTRPCClient();

    const list = await client.issues.list.query({
      project: "scout-web",
      tab: "regressed",
      q: "puuid",
      sort: "events",
    });
    expect(list.nextCursor).toBe("cur-2");
    expect(requests[0]).toEqual({
      method: "GET",
      path: "/trpc/issues.list",
      input: {
        0: {
          project: "scout-web",
          tab: "regressed",
          q: "puuid",
          sort: "events",
        },
      },
    });

    const updated = await client.issues.updateState.mutate({
      id: ATTENTION_ISSUE.id,
      state: "RESOLVED",
      expectedRevision: 3,
    });
    expect(updated.id).toBe(ATTENTION_ISSUE.id);
    expect(requests[1]).toEqual({
      method: "POST",
      path: "/trpc/issues.updateState",
      input: {
        0: { id: ATTENTION_ISSUE.id, state: "RESOLVED", expectedRevision: 3 },
      },
    });

    const bulk = await client.issues.bulkUpdate.mutate({
      ids: [ATTENTION_ISSUE.id],
      state: "MUTED",
    });
    expect(bulk.updatedCount).toBe(1);

    const tracker = await client.issues.createTrackerIssue.mutate({
      id: ATTENTION_ISSUE.id,
      urgency: "high",
      impact: "medium",
      effort: "s",
    });
    expect(tracker.trackerIssueIdentifier).toBe("AI-500");

    const failure: unknown = await client.overview.get
      .query()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TRPCClientError);
    expect(trpcErrorCode(failure)).toBe("SERVICE_UNAVAILABLE");
    expect(trpcErrorMessage(failure, "Unable to load")).toBe(
      "Upstream unavailable",
    );
  });

  test("the palette's issue search loads matching issues as a navigable section", async () => {
    const searches: unknown[] = [];
    const sections = await loadIssueSections(
      (input) => {
        searches.push(input);
        return Promise.resolve({ items: [ATTENTION_ISSUE], nextCursor: null });
      },
      " puuid ",
      new AbortController().signal,
    );
    expect(searches[0]).toEqual({ q: "puuid", tab: "all", limit: 8 });
    expect(sections.map((section) => section.heading)).toEqual([
      "Matching issues",
    ]);
    const navigated: string[] = [];
    sections[0]?.items[0]?.run?.({
      navigate: (to) => {
        navigated.push(to);
      },
      theme: createTestTheme(),
    });
    expect(navigated).toEqual(["/issues/ERR-42"]);
  });

  test("styles.css contains zero hardcoded hex colors", async () => {
    const cssText = await Bun.file(
      new URL("styles.css", import.meta.url),
    ).text();
    expect(cssText).not.toMatch(/#[0-9a-fA-F]{3,8}\b/u);
  });
});
