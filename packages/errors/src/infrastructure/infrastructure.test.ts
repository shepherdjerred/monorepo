import { describe, expect, it } from "vitest";
import { normalizeSentryEventPayload } from "#domain/envelope-normalize.ts";
import { behaviorConfig, BootstrapSchema } from "#infrastructure/config.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import {
  createMailOutboxClient,
  dispatchPendingOutbox,
  renderOutboxAlertEmail,
} from "#infrastructure/mail-outbox.ts";
import { CANONICAL_PROJECTS } from "#infrastructure/seed-projects.ts";
import { normalizeIgnoredItemType } from "#infrastructure/telemetry.ts";
import { createTrackerIssueClient } from "#infrastructure/tracker-client.ts";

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

    let shouldFail = true;
    const sentPayloads: string[] = [];
    const mail = createMailOutboxClient({
      baseUrl: "http://mail.mail.svc.cluster.local:7371",
      token: "mail-api-token",
      from: "Errors <errors@sjer.red>",
      to: "alerts@sjer.red",
      fetchFn: (_url, init) => {
        if (shouldFail) {
          return Promise.resolve(
            new Response("temporary outage", { status: 502 }),
          );
        }
        if (typeof init?.body === "string") {
          sentPayloads.push(init.body);
        }
        return Promise.resolve(
          Response.json(
            {
              id: "msg-1",
              rfcMessageId: "<msg-1@sjer.red>",
              status: "queued",
              deduplicated: false,
            },
            { status: 200 },
          ),
        );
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

    // After 35s backoff, retry succeeds
    shouldFail = false;
    const retryResult = await dispatchPendingOutbox({
      repo,
      mail,
      consolePublicOrigin: "https://errors.tailnet-1a49.ts.net",
      emailNotificationsEnabled: () => Promise.resolve(true),
      now: new Date(t0.getTime() + 35_000),
    });
    expect(retryResult).toEqual({ claimed: 1, sent: 1, failed: 0 });
    expect(sentPayloads[0]).toContain(
      "[Errors] New issue in Scout for LoL: Error",
    );
  });

  it("creates Tracker AI issues over tRPC HTTP", async () => {
    let capturedBody = "";
    const tracker = createTrackerIssueClient({
      apiUrl: "http://tracker.tracker.svc.cluster.local:7351",
      publicUrl: "https://tracker.tailnet-1a49.ts.net",
      fetchFn: (_url, init) => {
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
      url: "https://tracker.tailnet-1a49.ts.net/AI/issues/AI-599",
    });
    expect(capturedBody).toContain('"teamKey":"AI"');
    expect(capturedBody).toContain('"key":"service:errors"');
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
