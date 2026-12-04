import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";
import { createAdminServer } from "#server/admin-app.ts";
import { createIngestApp } from "#server/ingest-app.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";

const MACHINE_TOKEN = "trpc-machine-token-for-test-suite";
const VIEWER = {
  "Tailscale-User-Login": "jerred@sjer.red",
  "Tailscale-User-Name": "Jerred Shepherd",
};

async function setup(options: { readonly machineToken?: string } = {}) {
  const repo = createInMemoryErrorsRepository();
  await repo.seedCanonicalProjects();
  let ticket = 800;
  const server = createAdminServer({
    repo,
    machineToken: options.machineToken,
    trackerCreationEnabled: () => Promise.resolve(true),
    trackerClient: {
      issueUrlForIdentifier: (id) => `https://tracker.example/AI/issues/${id}`,
      createIssue: () => {
        ticket += 1;
        const identifier = `AI-${String(ticket)}`;
        return Promise.resolve({
          identifier,
          url: `https://tracker.example/AI/issues/${identifier}`,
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
    createTRPCClient<AppRouter>({
      links: [
        httpLink({
          url: "http://errors.local/trpc",
          headers: {
            ...init.headers,
            ...(init.token === undefined
              ? {}
              : { authorization: `Bearer ${init.token}` }),
          },
          fetch: async (input, request) =>
            server.app.request(
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url,
              {
                method: request?.method ?? "GET",
                headers: new Headers(Object.entries(request?.headers ?? {})),
                body: typeof request?.body === "string" ? request.body : null,
              },
              { peerAddress: "10.42.0.7" },
            ),
        }),
      ],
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

    const restResponse = await server.app.request(
      "http://errors.local/api/v1/issues?project=scout-for-lol",
    );
    const restIssues: unknown = await restResponse.json();
    expect(restIssues).toEqual(issues);

    const detail = await viewer.issues.get.query({ id: issue.id });
    const eventId = detail.latestEvent?.id ?? "";
    const events = await viewer.issues.events.query({ id: issue.id });
    expect(events.items).toHaveLength(1);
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
      id: issue.id,
      state: "RESOLVED_NEXT_RELEASE",
      expectedRevision: issue.revision,
    });
    expect(resolved.resolvedInRelease).toBe("2.0.0");
    await expect(
      viewer.issues.updateState.mutate({
        id: issue.id,
        state: "MUTED",
        expectedRevision: issue.revision,
      }),
    ).rejects.toSatisfy((error) => codeOf(error) === "CONFLICT");

    const bulk = await machine.issues.bulkUpdate.mutate({
      ids: [issue.id],
      state: "OPEN",
    });
    expect(bulk.updatedCount).toBe(1);

    const first = await viewer.issues.createTrackerIssue.mutate({
      id: issue.id,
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
    await expect(
      viewer.admin.importBugsink.mutate({ dryRun: true }),
    ).rejects.toSatisfy((error) => codeOf(error) === "BAD_REQUEST");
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
