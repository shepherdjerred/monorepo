import { MailCallError } from "@shepherdjerred/mail/sender";
import { DEFAULT_MAIL_SETTINGS } from "@shepherdjerred/mail/server/config.ts";
import { createApiServer } from "@shepherdjerred/mail/server/http-api.ts";
import { createMailMetrics } from "@shepherdjerred/mail/server/metrics.ts";
import { MailStore } from "@shepherdjerred/mail/server/store.ts";
import { describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { behaviorConfig, BootstrapSchema } from "#infrastructure/config.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import {
  createMailOutboxClient,
  dispatchPendingOutbox,
  renderOutboxAlertEmail,
} from "#infrastructure/mail-outbox.ts";
import {
  assertCanonicalProjectIdentities,
  CANONICAL_PROJECTS,
} from "#infrastructure/seed-projects.ts";
import { normalizeIgnoredItemType } from "#infrastructure/telemetry.ts";
import { createTrackerIssueClient } from "#infrastructure/tracker-client.ts";
import { trackerIssueRoute } from "#test-support/tracker-issue-route.ts";

describe("BootstrapSchema and behaviorConfig", () => {
  it("parses defaults and empty optional strings cleanly", async () => {
    const parsed = BootstrapSchema.parse({
      DATABASE_URL: "postgresql://errors:secret@127.0.0.1:5432/errors",
      ERRORS_INGEST_PORT: "",
      MAIL_API_URL: "",
      FEATURE_FLAGS_MODE: "disabled",
    });
    expect(parsed.PORT).toBe(7370);
    expect(parsed.ERRORS_INGEST_PORT).toBeUndefined();
    expect(parsed.MAIL_API_URL).toBeUndefined();
    expect(parsed.FEATURE_FLAGS_MODE).toBe("disabled");

    const cfg = behaviorConfig("production", true);
    expect(await cfg.value("ingestEnabled")).toBe(true);
    expect(await cfg.value("emailNotificationsEnabled")).toBe(true);
    expect(await cfg.value("trackerCreationEnabled")).toBe(true);
    expect(await cfg.value("telemetryEnabled")).toBe(true);
  });
});

it("links issues at the route Tracker declares", async () => {
  const { issueUrlForIdentifier } = createTrackerIssueClient({
    apiUrl: "http://tracker.tracker.svc.cluster.local:7351",
    publicUrl: "https://tracker.tailnet-1a49.ts.net",
  });
  expect(new URL(issueUrlForIdentifier("AI-599")).pathname).toBe(
    await trackerIssueRoute("AI-599"),
  );
});

describe("Outbound mail outbox and Tracker tRPC client", () => {
  it("dispatches outbox emails and retries failures with exponential backoff", async () => {
    const repo = createInMemoryErrorsRepository();
    await repo.seedCanonicalProjects();
    const scoutKey = CANONICAL_PROJECTS[0]?.publicKey ?? "";

    await repo.ingestEvent({
      projectId: 1,
      publicKey: scoutKey,
      normalizedEvent: normalizeSentryEventPayload({
        event_id: "evt_mail_1",
        exception: { values: [{ type: "Error", value: "DB timeout" }] },
      }),
    });

    const store = MailStore.open(":memory:");
    const metrics = createMailMetrics();
    let queued = 0;
    const mailServer = createApiServer({
      store,
      clients: {
        errors: {
          token: "mail-api-token",
          allowedFromDomains: ["sjer.red"],
        },
      },
      getSettings: async () => DEFAULT_MAIL_SETTINGS,
      onMessageQueued: () => {
        queued += 1;
      },
      metrics,
    });

    let shouldFail = true;
    const seenUrls: URL[] = [];
    const mail = createMailOutboxClient({
      baseUrl: "http://mail.mail.svc.cluster.local:7371",
      token: "mail-api-token",
      from: "Errors <errors@sjer.red>",
      to: "alerts@sjer.red",
      fetchFn: async (url, init) => {
        seenUrls.push(new URL(url));
        if (shouldFail) {
          return new Response("temporary outage", { status: 502 });
        }
        return mailServer.app.request(url, init);
      },
    });

    const t0 = new Date();
    const firstAttempt = await dispatchPendingOutbox({
      repo,
      mail,
      consolePublicOrigin: "https://errors.tailnet-1a49.ts.net",
      emailNotificationsEnabled: () => Promise.resolve(true),
      now: t0,
    });
    expect(firstAttempt).toEqual({ claimed: 1, sent: 0, failed: 1 });

    // Before backoff elapses, nothing is claimed
    const tooEarly = await dispatchPendingOutbox({
      repo,
      mail,
      consolePublicOrigin: "https://errors.tailnet-1a49.ts.net",
      emailNotificationsEnabled: () => Promise.resolve(true),
      now: new Date(t0.getTime() + 5000),
    });
    expect(tooEarly.claimed).toBe(0);

    // After 35s backoff, retry succeeds via tRPC
    shouldFail = false;
    const retryResult = await dispatchPendingOutbox({
      repo,
      mail,
      consolePublicOrigin: "https://errors.tailnet-1a49.ts.net",
      emailNotificationsEnabled: () => Promise.resolve(true),
      now: new Date(t0.getTime() + 35_000),
    });
    expect(retryResult).toEqual({ claimed: 1, sent: 1, failed: 0 });
    expect(seenUrls.map((url) => url.pathname)).toEqual([
      "/trpc/messages.send",
      "/trpc/messages.send",
    ]);

    const stored = store.listMessages({ limit: 10 }).items;
    expect(stored).toHaveLength(1);
    const detail = store.getMessageDetail(stored[0]?.id ?? "");
    expect(detail).toMatchObject({
      clientId: "errors",
      fromHeader: "Errors <errors@sjer.red>",
      recipients: ["alerts@sjer.red"],
      subject: "[Errors] New issue in Scout for LoL: Error",
      tag: "errors-new-issue",
    });
    expect(queued).toBe(1);

    const renderedMetrics = await metrics.register.metrics();
    expect(renderedMetrics).toContain(
      'mail_api_requests_total{surface="trpc",operation="send",client_id="errors",service="mail"} 1',
    );
    expect(renderedMetrics).not.toContain('surface="rest"');

    // Replaying the same messageId deduplicates and refusals surface MailCallError
    const email = {
      subject: "[Errors] Dedup check",
      htmlBody: "<p>dedup</p>",
      plainBody: "dedup",
      messageId: "<errors-dedup-1@sjer.red>",
      tag: "errors-new-issue",
    };
    await mail.send(email);
    await mail.send(email);
    expect(queued).toBe(2);

    const unauthorizedMail = createMailOutboxClient({
      baseUrl: "http://mail.mail.svc.cluster.local:7371",
      token: "wrong-token",
      from: "Errors <errors@sjer.red>",
      to: "alerts@sjer.red",
      fetchFn: async (url, init) => mailServer.app.request(url, init),
    });
    await expect(unauthorizedMail.send(email)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "unauthorized" &&
        error.status === 401,
    );

    const forbiddenMail = createMailOutboxClient({
      baseUrl: "http://mail.mail.svc.cluster.local:7371",
      token: "mail-api-token",
      from: "Errors <errors@evil.example>",
      to: "alerts@sjer.red",
      fetchFn: async (url, init) => mailServer.app.request(url, init),
    });
    await expect(
      forbiddenMail.send({ ...email, messageId: "<errors-forbid-1@sjer.red>" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof MailCallError &&
        error.kind === "forbidden" &&
        error.status === 403,
    );
  });

  it("creates Tracker AI issues over the typed tRPC client", async () => {
    let capturedUrl = "";
    let capturedBody = "";
    const tracker = createTrackerIssueClient({
      apiUrl: "http://tracker.tracker.svc.cluster.local:7351",
      publicUrl: "https://tracker.tailnet-1a49.ts.net",
      fetchFn: (url, init) => {
        capturedUrl = typeof url === "string" ? url : url.toString();
        if (typeof init?.body === "string") {
          capturedBody = init.body;
        }
        return Promise.resolve(
          Response.json(
            { result: { data: { identifier: "AI-599" } } },
            { status: 200 },
          ),
        );
      },
    });

    const created = await tracker.createIssue({
      title: "Scout for LoL: TypeError: Boom",
      description: "# TypeError\nBoom",
      urgency: "high",
      impact: "medium",
      effort: "s",
    });
    expect(created).toEqual({
      identifier: "AI-599",
      url: "https://tracker.tailnet-1a49.ts.net/issues/AI-599",
    });
    expect(capturedUrl).toBe(
      "http://tracker.tracker.svc.cluster.local:7351/trpc/issues.create",
    );
    expect(capturedBody).toContain('"teamKey":"AI"');
    expect(capturedBody).toContain('"kind":"runner"');
    expect(capturedBody).toContain('"key":"service:errors"');
  });

  it("surfaces tRPC errors when Tracker rejects issue creation", async () => {
    const tracker = createTrackerIssueClient({
      apiUrl: "http://tracker.tracker.svc.cluster.local:7351",
      publicUrl: "https://tracker.tailnet-1a49.ts.net",
      fetchFn: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                message: "Team AI is unavailable",
                code: -32_603,
                data: {
                  code: "INTERNAL_SERVER_ERROR",
                  httpStatus: 500,
                  path: "issues.create",
                },
              },
            },
            { status: 500 },
          ),
        ),
    });

    await expect(
      tracker.createIssue({
        title: "Scout for LoL: TypeError: Boom",
        description: "# TypeError\nBoom",
        urgency: "high",
        impact: "medium",
        effort: "s",
      }),
    ).rejects.toThrow("Team AI is unavailable");
  });
});

describe("renderOutboxAlertEmail", () => {
  const item = {
    id: "1",
    issueId: "iss-1",
    eventId: "evt-1",
    kind: "REGRESSION" as const,
    messageId: "msg-1",
    attempts: 0,
    projectSlug: "scout",
    projectName: "Scout <API>",
    issueType: "TypeError",
    issueValue: "boom",
    transaction: "POST /x",
    release: "r1",
    environment: null,
    stacktraceMd: "TypeError: boom\n    at fn (a.ts:1:1)",
  };

  it("renders the shared email layout with escaped content and an intact plain body", () => {
    const email = renderOutboxAlertEmail(item, "https://errors.example/");
    expect(email.subject).toBe("[Errors] Regression in Scout <API>: TypeError");
    expect(email.htmlBody).toContain("<!DOCTYPE html>");
    expect(email.htmlBody).toContain("Regression in Scout &lt;API&gt;");
    expect(email.htmlBody).toContain(
      'href="https://errors.example/issues/iss-1"',
    );
    expect(email.htmlBody).toContain("Stack trace");
    expect(email.htmlBody).toContain("at fn (a.ts:1:1)");
    expect(email.htmlBody).toContain("POST /x");
    expect(email.htmlBody).not.toContain("Environment");
    expect(email.htmlBody).not.toContain("text-transform");
    expect(email.plainBody).toContain("Project: Scout <API> (scout)");
    expect(email.plainBody).toContain(
      "Issue URL: https://errors.example/issues/iss-1",
    );
    expect(email.tag).toBe("errors-regression");
  });
});

describe("getProjectAuth and normalizeIgnoredItemType", () => {
  it("quarantines only conflicting canonical IDs and keeps other projects ingesting", async () => {
    const reports: number[][] = [];
    const repo = createInMemoryErrorsRepository({
      onCanonicalProjectConflicts: (conflicts) =>
        reports.push(conflicts.map((entry) => entry.id)),
    });
    const original = {
      id: 101,
      slug: "occupied",
      name: "Occupied",
      publicKey: "key-one",
    };
    const desired = { ...original, slug: "desired" };
    const safe = { id: 102, slug: "safe", name: "Safe", publicKey: "key-two" };
    await repo.seedCanonicalProjects([original]);
    expect(await repo.seedCanonicalProjects([desired, safe])).toBe(1);
    expect(reports).toEqual([[], [101]]);
    expect(await repo.getProjectAuth(101)).toBeNull();
    const event = normalizeSentryEventPayload({
      event_id: "event-1",
      message: "failure",
    });
    expect(
      await repo.ingestEvent({
        projectId: 101,
        publicKey: "key-one",
        normalizedEvent: event,
      }),
    ).toEqual({ status: "unauthorized" });
    const result = await repo.ingestEvent({
      projectId: 102,
      publicKey: "key-two",
      normalizedEvent: event,
    });
    expect(result.status).toBe("accepted");
  });

  it("rejects canonical project ID, slug and public key collisions", () => {
    const seed = {
      id: 18,
      slug: "tracker",
      name: "Tracker",
      publicKey: "public-key",
    };
    expect(() =>
      assertCanonicalProjectIdentities([seed], [seed]),
    ).not.toThrow();
    for (const conflicting of [
      { ...seed, slug: "other" },
      { ...seed, id: 19 },
      { ...seed, publicKey: "wrong-key" },
      { id: 19, slug: "other", publicKey: seed.publicKey },
    ]) {
      expect(() =>
        assertCanonicalProjectIdentities([seed], [conflicting]),
      ).toThrow("Canonical Errors project identity conflict");
    }
  });

  it("returns minimal project auth fields or null when missing", async () => {
    const repo = createInMemoryErrorsRepository();
    await repo.seedCanonicalProjects();

    const auth = await repo.getProjectAuth(1);
    expect(auth).toEqual({
      id: 1,
      slug: CANONICAL_PROJECTS[0]?.slug,
      publicKey: CANONICAL_PROJECTS[0]?.publicKey,
    });
    expect(await repo.getProjectAuth(999_999)).toBeNull();
  });

  it("normalizes allowlisted ignored envelope item types and bounds unknown types to other", () => {
    for (const allowed of [
      "session",
      "sessions",
      "client_report",
      "transaction",
      "span",
      "log",
      "attachment",
      "check_in",
      "profile",
      "replay_event",
      "replay_recording",
      "user_report",
      "feedback",
      "metric",
      "empty",
    ]) {
      expect(normalizeIgnoredItemType(allowed)).toBe(allowed);
    }
    expect(normalizeIgnoredItemType("arbitrary_client_type")).toBe("other");
    expect(normalizeIgnoredItemType("")).toBe("other");
  });
});
