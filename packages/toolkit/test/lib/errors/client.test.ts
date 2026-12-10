import { afterEach, describe, expect, test } from "vitest";
import { requiredCredentialsFor } from "#lib/credential-commands.ts";
import {
  createTrackerIssue,
  getEvent,
  getEventStacktrace,
  getEventStacktraceJson,
  getIssue,
  getIssueEvents,
  getIssues,
  getOverview,
  getProject,
  getProjects,
  getReleases,
  importBugsink,
  updateIssuesState,
} from "#lib/errors/client.ts";
import { errorsBaseUrl } from "#lib/errors/http.ts";
import { restoreErrorsTestEnvironment } from "./test-env.ts";
import {
  installErrorsTrpcMock,
  procedureTable,
  TrpcFailure,
  type RecordedCall,
} from "./trpc-mock.ts";

const ISSUE_ID_1 = "11111111-1111-4111-8111-111111111111";
const ISSUE_ID_2 = "22222222-2222-4222-8222-222222222222";
const EVENT_UUID_1 = "33333333-3333-4333-8333-333333333333";
const EVENT_UUID_2 = "44444444-4444-4444-8444-444444444444";
const RELEASE_UUID_1 = "55555555-5555-4555-8555-555555555555";

/** The page a list call asked for (`cursor`), from its decoded input. */
function cursorOf(call: RecordedCall): unknown {
  return typeof call.input === "object" && call.input !== null
    ? Reflect.get(call.input, "cursor")
    : undefined;
}

function makeProject(id = 1, slug = "scout-for-lol") {
  return {
    id,
    slug,
    name: "Scout",
    publicKey: "pub_key_123",
    dsn: `https://pub_key_123@logging.sjer.red/${String(id)}`,
    legacyDsn: `https://pub_key_123@bugsink.sjer.red/${String(id)}`,
    digestedEventCount: 12,
    storedEventCount: 5,
    unresolvedCount: 2,
    regressedCount: 1,
    mutedCount: 0,
    activeIssues7d: 2,
    alertOnNewIssue: true,
    alertOnRegression: true,
    retentionMaxEvents: 50,
    createdAt: "2026-11-24T00:00:00.000Z",
  };
}

function makeIssue(
  id = ISSUE_ID_1,
  state: "OPEN" | "RESOLVED" | "RESOLVED_NEXT_RELEASE" | "MUTED" = "OPEN",
) {
  return {
    id,
    projectId: 1,
    projectSlug: "scout-for-lol",
    projectName: "Scout",
    primaryFingerprint: "fp-1",
    type: "TypeError",
    value: "Cannot read properties of undefined",
    transaction: "GET /api/matches",
    level: "error",
    state,
    resolvedInRelease: null,
    regressedCount: 0,
    digestedEventCount: 4,
    storedEventCount: 4,
    firstSeen: "2026-11-24T01:00:00.000Z",
    lastSeen: "2026-11-24T02:00:00.000Z",
    lastRelease: "1.0.0",
    trackerIssueIdentifier: null,
    revision: 1,
  };
}

function makeEventItem(id = EVENT_UUID_1, eventId = "evt_abc123") {
  return {
    id,
    eventId,
    issueId: ISSUE_ID_1,
    projectId: 1,
    timestamp: "2026-11-24T02:00:00.000Z",
    ingestedAt: "2026-11-24T02:00:01.000Z",
    release: "1.0.0",
    environment: "production",
    platform: "javascript",
    level: "error",
    transaction: "GET /api/matches",
  };
}

function makeEventDetail(id = EVENT_UUID_1) {
  return {
    ...makeEventItem(id),
    stacktraceMd: "TypeError: boom\n  at handler (app.ts:10:5)",
    exceptions: [
      {
        type: "TypeError",
        value: "boom",
        mechanismType: "generic",
        handled: false,
        frames: [
          {
            filename: "app.ts",
            module: null,
            function: "handler",
            lineno: 10,
            colno: 5,
            inApp: true,
            preContext: [],
            contextLine: "throw new TypeError('boom')",
            postContext: [],
            vars: null,
          },
        ],
      },
    ],
    breadcrumbs: [],
    tags: { service: "scout" },
    contexts: {},
    request: null,
    sdk: { name: "@sentry/bun", version: "11.16.0" },
    rawData: {},
  };
}

afterEach(() => {
  restoreErrorsTestEnvironment();
});

describe("errors credential and URL configuration", () => {
  test("requires no mandatory 1Password credential for tailnet operations", () => {
    expect(requiredCredentialsFor("errors", undefined)).toEqual([]);
    expect(requiredCredentialsFor("errors", "issues")).toEqual([]);
    expect(requiredCredentialsFor("errors", "resolve")).toEqual([]);
    expect(requiredCredentialsFor("errors", "import-bugsink")).toEqual([]);
  });

  test("defaults ERRORS_URL to tailnet and normalizes /api/v1 suffix", async () => {
    Reflect.deleteProperty(Bun.env, "ERRORS_URL");
    expect(errorsBaseUrl()).toBe("https://errors.tailnet-1a49.ts.net");
    expect(errorsBaseUrl("https://errors.example.test/api/v1/")).toBe(
      "https://errors.example.test",
    );
    Bun.env["ERRORS_URL"] = "https://errors.example.test/api/v1";
    const calls = installErrorsTrpcMock(() => ({ items: [] }));
    await getProjects();
    expect(calls[0]?.url).toMatch(
      /^https:\/\/errors\.example\.test\/trpc\/projects\.list\?/u,
    );
  });

  test("rejects credentials and unsupported protocols in ERRORS_URL", () => {
    expect(() =>
      errorsBaseUrl("https://user:secret@errors.example.test"),
    ).toThrow(/credentials/u);
    expect(() => errorsBaseUrl("ftp://errors.example.test")).toThrow(
      /http or https/u,
    );
  });

  test("attaches optional ERRORS_TOKEN without leaking it on API failure", async () => {
    const secret = "errors-super-secret-bearer-token";
    Bun.env["ERRORS_URL"] = "https://errors.example.test";
    Bun.env["ERRORS_TOKEN"] = secret;

    const calls = installErrorsTrpcMock(() => {
      throw new TrpcFailure("FORBIDDEN", 403, "Forbidden");
    });

    await expect(getProjects()).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).toContain("Errors API error (403): Forbidden");
      expect(message).not.toContain(secret);
      return true;
    });
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${secret}`);
  });
});

describe("errors read client", () => {
  test("fetches overview, projects, project detail, issue detail, event, stacktrace, and releases", async () => {
    Reflect.deleteProperty(Bun.env, "ERRORS_TOKEN");
    Bun.env["ERRORS_URL"] = "https://errors.example.test";

    const stacktrace = {
      id: EVENT_UUID_1,
      eventId: "evt_abc123",
      issueId: ISSUE_ID_1,
      stacktraceMd: "# Stacktrace\n`app.ts:10`",
    };
    const calls = installErrorsTrpcMock(
      procedureTable({
        "overview.get": () => ({
          viewer: { login: "jerred@tailnet", displayName: "Jerred" },
          totalUnresolved: 2,
          totalRegressed: 1,
          activeIssues7d: 2,
          events24h: 10,
          totalDigestedEvents: 12,
          totalStoredEvents: 5,
          projects: [makeProject()],
          attentionIssues: [makeIssue()],
        }),
        "projects.list": () => ({ items: [makeProject()] }),
        "projects.get": () => makeProject(),
        "issues.get": () => ({
          ...makeIssue(),
          fingerprints: ["fp-1"],
          latestEvent: makeEventDetail(),
        }),
        "events.get": () => makeEventDetail(),
        "events.stacktrace": () => stacktrace,
        "releases.list": () => ({
          items: [
            {
              id: RELEASE_UUID_1,
              projectId: 1,
              projectSlug: "scout-for-lol",
              version: "1.0.0",
              releasedAt: "2026-11-24T00:00:00.000Z",
            },
          ],
        }),
      }),
    );

    const overview = await getOverview();
    expect(overview.totalUnresolved).toBe(2);
    const projects = await getProjects();
    expect(projects[0]?.slug).toBe("scout-for-lol");
    const project = await getProject("scout-for-lol");
    expect(project.id).toBe(1);
    const detail = await getIssue(ISSUE_ID_1);
    expect(detail.fingerprints).toEqual(["fp-1"]);
    const eventDetail = await getEvent(EVENT_UUID_1);
    expect(eventDetail.eventId).toBe("evt_abc123");
    expect(await getEventStacktrace(EVENT_UUID_1)).toContain("app.ts:10");
    expect(await getEventStacktraceJson(EVENT_UUID_1)).toEqual(stacktrace);
    const releases = await getReleases("scout-for-lol");
    expect(releases[0]?.version).toBe("1.0.0");
    expect(
      calls.map((call) => [call.method, call.procedure, call.input]),
    ).toEqual([
      ["GET", "overview.get", undefined],
      ["GET", "projects.list", undefined],
      ["GET", "projects.get", { idOrSlug: "scout-for-lol" }],
      ["GET", "issues.get", { id: ISSUE_ID_1 }],
      ["GET", "events.get", { id: EVENT_UUID_1 }],
      ["GET", "events.stacktrace", { id: EVENT_UUID_1 }],
      ["GET", "events.stacktrace", { id: EVENT_UUID_1 }],
      ["GET", "releases.list", { project: "scout-for-lol" }],
    ]);
    expect(calls.every((r) => r.headers.get("authorization") === null)).toBe(
      true,
    );
  });

  test("paginates issues only when --all or --limit is set, and stops at limit", async () => {
    Bun.env["ERRORS_URL"] = "https://errors.example.test";

    const singlePageRequests = installErrorsTrpcMock(() => ({
      items: [makeIssue(ISSUE_ID_1)],
      nextCursor: "cursor-page-2",
    }));
    const firstPageOnly = await getIssues({
      project: "scout-for-lol",
      tab: "unresolved",
    });
    expect(firstPageOnly).toHaveLength(1);
    expect(singlePageRequests).toHaveLength(1);
    expect(singlePageRequests[0]?.input).toEqual({
      project: "scout-for-lol",
      tab: "unresolved",
    });

    const allRequests = installErrorsTrpcMock((call) =>
      cursorOf(call) === "cursor-2"
        ? { items: [makeIssue(ISSUE_ID_2)], nextCursor: null }
        : { items: [makeIssue(ISSUE_ID_1)], nextCursor: "cursor-2" },
    );
    const allIssues = await getIssues({ all: true });
    expect(allIssues.map((i) => i.id)).toEqual([ISSUE_ID_1, ISSUE_ID_2]);
    expect(allRequests).toHaveLength(2);

    const limitedRequests = installErrorsTrpcMock(() => ({
      items: [makeIssue(ISSUE_ID_1), makeIssue(ISSUE_ID_2)],
      nextCursor: "cursor-2",
    }));
    const limited = await getIssues({ limit: 1 });
    expect(limited.map((i) => i.id)).toEqual([ISSUE_ID_1]);
    expect(limitedRequests).toHaveLength(1);
    expect(limitedRequests[0]?.input).toEqual({ limit: 1 });

    const zeroRequests = installErrorsTrpcMock(() => ({
      items: [],
      nextCursor: null,
    }));
    expect(await getIssues({ limit: 0 })).toEqual([]);
    expect(zeroRequests).toHaveLength(0);
  });

  test("detects cursor cycles and paginates issue events up to limit", async () => {
    Bun.env["ERRORS_URL"] = "https://errors.example.test";

    installErrorsTrpcMock(() => ({
      items: [makeIssue(ISSUE_ID_1)],
      nextCursor: "same",
    }));
    await expect(getIssues({ all: true })).rejects.toThrow(/pagination cycle/u);

    installErrorsTrpcMock((call) =>
      cursorOf(call) === "ev-2"
        ? { items: [makeEventItem(EVENT_UUID_2, "evt_2")], nextCursor: null }
        : { items: [makeEventItem(EVENT_UUID_1, "evt_1")], nextCursor: "ev-2" },
    );
    const events = await getIssueEvents(ISSUE_ID_1, { limit: 2 });
    expect(events.map((e) => e.eventId)).toEqual(["evt_1", "evt_2"]);
  });
});

describe("errors write client", () => {
  test("uses issues.updateState for one issue and issues.bulkUpdate for several", async () => {
    Bun.env["ERRORS_URL"] = "https://errors.example.test";

    const requests = installErrorsTrpcMock(
      procedureTable({
        "issues.updateState": () => ({
          ...makeIssue(ISSUE_ID_1, "RESOLVED_NEXT_RELEASE"),
          fingerprints: ["fp-1"],
          latestEvent: null,
        }),
        "issues.bulkUpdate": () => ({
          updatedCount: 2,
          items: [
            makeIssue(ISSUE_ID_1, "MUTED"),
            makeIssue(ISSUE_ID_2, "MUTED"),
          ],
        }),
      }),
    );

    const single = await updateIssuesState({
      ids: [ISSUE_ID_1],
      state: "RESOLVED_NEXT_RELEASE",
      resolvedInRelease: "2.0.0",
    });
    expect(single.updatedCount).toBe(1);
    expect(single.items[0]).not.toHaveProperty("latestEvent");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(
      "https://errors.example.test/trpc/issues.updateState?batch=1",
    );
    expect(requests[0]?.input).toEqual({
      id: ISSUE_ID_1,
      state: "RESOLVED_NEXT_RELEASE",
      resolvedInRelease: "2.0.0",
    });

    const bulk = await updateIssuesState({
      ids: [ISSUE_ID_1, ISSUE_ID_2],
      state: "MUTED",
    });
    expect(bulk.updatedCount).toBe(2);
    expect(requests[1]?.method).toBe("POST");
    expect(requests[1]?.procedure).toBe("issues.bulkUpdate");
    expect(requests[1]?.input).toEqual({
      ids: [ISSUE_ID_1, ISSUE_ID_2],
      state: "MUTED",
    });
  });

  test("sends tracker-issue and import-bugsink payloads", async () => {
    Bun.env["ERRORS_URL"] = "https://errors.example.test";

    const requests = installErrorsTrpcMock(
      procedureTable({
        "issues.createTrackerIssue": () => ({
          trackerIssueIdentifier: "AI-101",
          trackerUrl: "https://tracker.tailnet-1a49.ts.net/issues/AI-101",
          created: true,
          issue: { ...makeIssue(ISSUE_ID_1), trackerIssueIdentifier: "AI-101" },
        }),
        "admin.importBugsink": () => ({
          dryRun: true,
          projectsImported: 3,
          releasesImported: 10,
          issuesImported: 25,
          eventsImported: 100,
          eventsSkippedExisting: 5,
          fingerprintsRegistered: 28,
          durationMs: 412,
        }),
      }),
    );

    const tracker = await createTrackerIssue(ISSUE_ID_1, {
      title: "Fix TypeError in matches",
      urgency: "high",
      impact: "medium",
      effort: "s",
    });
    expect(tracker.trackerIssueIdentifier).toBe("AI-101");
    expect(requests[0]?.input).toEqual({
      id: ISSUE_ID_1,
      title: "Fix TypeError in matches",
      urgency: "high",
      impact: "medium",
      effort: "s",
    });

    const imported = await importBugsink({
      baseUrl: "https://bugsink.sjer.red",
      projectId: 7,
      concurrency: 4,
      dryRun: true,
    });
    expect(imported.issuesImported).toBe(25);
    expect(requests[1]?.input).toEqual({
      baseUrl: "https://bugsink.sjer.red",
      projectId: 7,
      concurrency: 4,
      dryRun: true,
    });
  });
});
