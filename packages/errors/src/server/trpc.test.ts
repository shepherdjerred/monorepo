import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import type { FetchIssueMentions } from "#infrastructure/mentions-client.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";
import { createAdminServer } from "#server/admin-app.ts";
import { createIngestApp } from "#server/ingest-app.ts";
import { errorsRouter } from "#server/trpc-router.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";

const MACHINE_TOKEN = "trpc-machine-token-for-test-suite";
const VIEWER = {
  "Tailscale-User-Login": "jerred@sjer.red",
  "Tailscale-User-Name": "Jerred Shepherd",
};

async function setup(
  options: {
    readonly machineToken?: string;
    readonly fetchMentions?: FetchIssueMentions;
  } = {},
) {
  const repo = createInMemoryErrorsRepository();
  await repo.seedCanonicalProjects();
  let ticket = 800;
  const server = createAdminServer({
    repo,
    machineToken: options.machineToken,
    fetchMentions: options.fetchMentions,
    trackerCreationEnabled: () => Promise.resolve(true),
    trackerClient: {
      issueUrlForIdentifier: (id) => `https://tracker.example/issues/${id}`,
      createIssue: () => {
        ticket += 1;
        const identifier = `AI-${String(ticket)}`;
        return Promise.resolve({
          identifier,
          url: `https://tracker.example/issues/${identifier}`,
        });
      },
    },
  });

  // One event in scout-for-lol, so there is an issue to read and change.
  const scoutKey = CANONICAL_PROJECTS[0]?.publicKey ?? "";
  const ingested = await createIngestApp({ repo }).request(
    "http://ingest.local/api/1/envelope",
    {
      method: "POST",
      body: [
        JSON.stringify({ dsn: `https://${scoutKey}@logging.sjer.red/1` }),
        JSON.stringify({ type: "event" }),
        JSON.stringify({
          event_id: "cccccccccccccccccccccccccccccccc",
          release: "2.0.0",
          exception: { values: [{ type: "RangeError", value: "tRPC crash" }] },
        }),
      ].join("\n"),
    },
  );
  expect(ingested.status).toBe(200);

  /** A typed caller; `headers` stand in for the Tailscale ingress proxy. */
  const caller = (
    init: {
      readonly token?: string;
      readonly headers?: Record<string, string>;
    } = {},
  ) =>
    createConsoleClient<AppRouter>({
      url: "http://errors.local",
      ...(init.token === undefined ? {} : { token: init.token }),
      fetch: async (input, request) => {
        const headers = new Headers(request?.headers);
        for (const [name, value] of Object.entries(init.headers ?? {})) {
          headers.set(name, value);
        }
        return server.app.request(
          input instanceof Request ? input : new Request(input),
          { ...request, headers },
          { peerAddress: "10.42.0.7" },
        );
      },
    });

  return { server, caller };
}

function codeOf(error: unknown): unknown {
  return error instanceof TRPCClientError ? error.data?.code : undefined;
}

describe("errors tRPC router", () => {
  it("serves the same reads as the REST API", async () => {
    const { server, caller } = await setup();
    const viewer = caller({ headers: VIEWER });

    const overview = await viewer.overview.get.query();
    expect(overview.viewer).toEqual({
      login: "jerred@sjer.red",
      displayName: "Jerred Shepherd",
    });
    expect(overview.totalUnresolved).toBe(1);
    await expect(caller().overview.get.query()).resolves.toMatchObject({
      viewer: { login: null, displayName: null },
    });

    const projects = await viewer.projects.list.query();
    expect(projects.items.map((project) => project.slug)).toContain(
      "scout-for-lol",
    );
    await expect(
      viewer.projects.get.query({ idOrSlug: "1" }),
    ).resolves.toMatchObject({ slug: "scout-for-lol" });

    const issues = await viewer.issues.list.query({ project: "scout-for-lol" });
    const issue = issues.items[0];
    if (issue === undefined) throw new Error("Expected the ingested issue");
    expect(issue.type).toBe("RangeError");
    expect(issue.identifier).toBe("ERR-1");

    const restResponse = await server.app.request(
      "http://errors.local/api/v1/issues?project=scout-for-lol",
    );
    const restIssues: unknown = await restResponse.json();
    expect(restIssues).toEqual(issues);

    const detail = await viewer.issues.get.query({ id: issue.id });
    expect(detail.identifier).toBe("ERR-1");
    await expect(viewer.issues.get.query({ id: "ERR-1" })).resolves.toEqual(
      detail,
    );
    await expect(viewer.issues.get.query({ id: "err-1" })).resolves.toEqual(
      detail,
    );
    await expect(
      viewer.issues.list.query({ q: "err-1" }),
    ).resolves.toMatchObject({
      items: [{ id: issue.id, identifier: "ERR-1" }],
    });
    const eventId = detail.latestEvent?.id ?? "";
    const events = await viewer.issues.events.query({ id: issue.id });
    expect(events.items).toHaveLength(1);
    await expect(viewer.issues.events.query({ id: "err-1" })).resolves.toEqual(
      events,
    );
    await expect(
      viewer.events.get.query({ id: eventId }),
    ).resolves.toMatchObject({ eventId: "cccccccccccccccccccccccccccccccc" });
    const stacktrace = await viewer.events.stacktrace.query({ id: eventId });
    expect(stacktrace.stacktraceMd).toContain("tRPC crash");
    const releases = await viewer.releases.list.query({
      project: "scout-for-lol",
    });
    expect(releases.items[0]?.version).toBe("2.0.0");
    await expect(viewer.ops.summary.query()).resolves.toMatchObject({
      totalUnresolved: 1,
    });

    await expect(
      viewer.issues.get.query({ id: "00000000-0000-4000-8000-000000000000" }),
    ).rejects.toSatisfy((error) => codeOf(error) === "NOT_FOUND");
    await expect(viewer.issues.get.query({ id: "ERR-999" })).rejects.toSatisfy(
      (error) => codeOf(error) === "NOT_FOUND",
    );
    await expect(viewer.issues.list.query({ limit: 5000 })).rejects.toSatisfy(
      (error) => codeOf(error) === "BAD_REQUEST",
    );
  });

  it("lets a viewer or the machine token change state, and no one else", async () => {
    const { caller } = await setup({ machineToken: MACHINE_TOKEN });
    const anonymous = caller();
    const viewer = caller({ headers: VIEWER });
    const machine = caller({ token: MACHINE_TOKEN });

    await expect(
      anonymous.projects.create.mutate({ name: "Blocked" }),
    ).rejects.toSatisfy((error) => codeOf(error) === "UNAUTHORIZED");
    await expect(
      caller({ token: "wrong-token" }).projects.create.mutate({
        name: "Blocked",
      }),
    ).rejects.toSatisfy((error) => codeOf(error) === "UNAUTHORIZED");
    const created = await machine.projects.create.mutate({
      name: "New Service",
    });
    expect(created.id).toBeGreaterThanOrEqual(100);

    const issues = await viewer.issues.list.query({});
    const issue = issues.items[0];
    if (issue === undefined) throw new Error("Expected the ingested issue");

    const resolved = await viewer.issues.updateState.mutate({
      id: "err-1",
      state: "RESOLVED_NEXT_RELEASE",
      expectedRevision: issue.revision,
    });
    expect(resolved.id).toBe(issue.id);
    expect(resolved.identifier).toBe("ERR-1");
    expect(resolved.resolvedInRelease).toBe("2.0.0");
    await expect(
      viewer.issues.updateState.mutate({
        id: issue.id,
        state: "MUTED",
        expectedRevision: issue.revision,
      }),
    ).rejects.toSatisfy((error) => codeOf(error) === "CONFLICT");

    const bulk = await machine.issues.bulkUpdate.mutate({
      ids: ["ERR-1"],
      state: "OPEN",
    });
    expect(bulk.updatedCount).toBe(1);

    const first = await viewer.issues.createTrackerIssue.mutate({
      id: "err-1",
      urgency: "high",
    });
    expect(first.created).toBe(true);
    const second = await viewer.issues.createTrackerIssue.mutate({
      id: issue.id,
    });
    expect(second).toMatchObject({
      created: false,
      trackerIssueIdentifier: first.trackerIssueIdentifier,
    });

    await expect(
      viewer.releases.create.mutate({
        project: "scout-for-lol",
        version: "2.1.0",
      }),
    ).resolves.toMatchObject({ version: "2.1.0" });
  });

  it("keeps mutations open when no machine token is configured, as REST does", async () => {
    const { caller } = await setup();
    const created = await caller().projects.create.mutate({ name: "Open" });
    const updated = await caller().projects.update.mutate({
      idOrSlug: created.slug,
      alertOnNewIssue: false,
    });
    expect(updated.alertOnNewIssue).toBe(false);
  });

  it("enforces auth and defaults to dry-run on retention.run (tRPC and REST)", async () => {
    const { server, caller } = await setup({ machineToken: MACHINE_TOKEN });

    await expect(caller().retention.run.mutate()).rejects.toSatisfy(
      (error) => codeOf(error) === "UNAUTHORIZED",
    );

    const restUnauth = await server.app.request(
      "http://errors.local/api/v1/retention/run",
      { method: "POST" },
    );
    expect(restUnauth.status).toBe(401);

    const machine = caller({ token: MACHINE_TOKEN });
    const dryRunResult = await machine.retention.run.mutate();
    expect(dryRunResult.dryRun).toBe(true);
    expect(dryRunResult.deletedIssueCount).toBe(0);

    const restDefault = await server.app.request(
      "http://errors.local/api/v1/retention/run",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${MACHINE_TOKEN}` },
      },
    );
    expect(restDefault.status).toBe(200);
    await expect(restDefault.json()).resolves.toMatchObject({
      dryRun: true,
      deletedIssueCount: 0,
      hasMore: false,
    });

    const restInvalid = await server.app.request(
      "http://errors.local/api/v1/retention/run",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${MACHINE_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ batchSize: 1000 }),
      },
    );
    expect(restInvalid.status).toBe(400);
  });

  it("counts REST and tRPC requests by route, the gate for deleting REST", async () => {
    const { server, caller } = await setup();
    await caller().projects.list.query();
    await server.app.request("http://errors.local/api/v1/projects");
    const scrape = await server.app.request("http://errors.local/metrics");
    const metrics = await scrape.text();
    expect(metrics).toMatch(
      /errors_http_request_duration_seconds_count\{[^}]*route="\/api\/v1\/projects"[^}]*\} 1/u,
    );
    expect(metrics).toMatch(
      /errors_http_request_duration_seconds_count\{[^}]*route="\/trpc\/\*"[^}]*\} 1/u,
    );
  });
});

describe("errors tRPC router mentions", () => {
  it("queries read-time backlinks by canonical ERR-N short ID for UUID or ERR-N inputs", async () => {
    const calls: { ref: string; limit: number }[] = [];
    const { caller } = await setup({
      fetchMentions: (ref, limit) => {
        calls.push({ ref, limit });
        return Promise.resolve({
          ref,
          items: [
            {
              identifier: "AI-412",
              kind: "tracker-issue",
              title: "Fix tRPC crash",
              status: "Todo",
              url: "https://tracker.tailnet-1a49.ts.net/issues/AI-412",
              reasons: ["mention"],
              snippet: `Linked to ${ref}`,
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
        });
      },
    });

    const list = await caller().issues.list.query({ project: "scout-for-lol" });
    const issue = list.items[0];
    if (issue === undefined) throw new Error("Expected ingested issue");

    const byUuid = await caller().issues.mentions.query({
      id: issue.id,
      limit: 20,
    });
    const byShortId = await caller().issues.mentions.query({ id: "ERR-1" });

    expect(calls).toEqual([
      { ref: "ERR-1", limit: 20 },
      { ref: "ERR-1", limit: 50 },
    ]);
    expect(byUuid.ref).toBe("ERR-1");
    expect(byUuid.items[0]?.identifier).toBe("AI-412");
    expect(byShortId.sources).toContainEqual({
      source: "incidents",
      status: "unavailable",
      error: "Timed out after 2500ms",
    });

    await expect(
      caller().issues.mentions.query({ id: "ERR-9999" }),
    ).rejects.toSatisfy((error) => codeOf(error) === "NOT_FOUND");
  });

  it("lists every Errors tRPC procedure in the console telemetry catalog", () => {
    const entry = CONSOLES.find(({ id }) => id === "errors");
    expect(
      [...(entry?.procedures ?? [])].toSorted(),
      "Update the errors entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts",
    ).toEqual(Object.keys(errorsRouter._def.procedures).toSorted());
  });
});
