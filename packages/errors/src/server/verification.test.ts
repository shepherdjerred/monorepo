import { expect, test } from "vitest";
import { z } from "zod";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import { createAdminServer } from "#server/admin-app.ts";
import { createIngestApp } from "#server/ingest-app.ts";
import { EventDetailSchema } from "#shared/event-contract.ts";
import {
  CheckInListResponseSchema,
  SelfTestListResponseSchema,
  SelfTestVerificationItemSchema,
} from "#shared/verification-contract.ts";

const SAMPLE_SOURCE_MAP = {
  version: 3,
  sources: ["src/checkout.tsx"],
  sourcesContent: [
    [
      "export function submitOrder(id: string) {",
      "  if (!id) {",
      "    throw new Error('missing order id');",
      "  }",
      "}",
    ].join("\n"),
  ],
  names: ["submitOrder"],
  // Line 1, col 0 -> src/checkout.tsx, origLine 2 (1-based: 3), origCol 4 (1-based: 5), name "submitOrder"
  mappings: "AAEIA",
};

const SelfTestIngestResponseSchema = z.object({
  id: z.string(),
  syntheticTest: z.boolean(),
  verified: z.boolean(),
  verification: SelfTestVerificationItemSchema,
});

function buildEnvelope(payload: Record<string, unknown>, dsn?: string): string {
  const header = dsn === undefined ? {} : { dsn };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(payload)}\n`;
}

test("records and queries startup check-ins via DSN auth and admin API", async () => {
  const repo = createInMemoryErrorsRepository();
  const project = await repo.createProject({
    name: "Hub",
    slug: "hub",
    alertOnNewIssue: true,
    alertOnRegression: true,
    retentionMaxEvents: 200,
  });
  const ingest = createIngestApp({ repo });
  const admin = createAdminServer({
    repo,
    machineToken: "secret-token",
    trackerClient: null,
    trackerCreationEnabled: () => Promise.resolve(false),
  });

  const unauth = await ingest.request(`/api/${String(project.id)}/check-ins`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      component: "hub-server",
      release: "2026.12.26-abc",
      environment: "production",
    }),
  });
  expect(unauth.status).toBe(401);

  const created = await ingest.request(`/api/${String(project.id)}/check-ins`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${project.publicKey}`,
    },
    body: JSON.stringify({
      component: "hub-server",
      release: "2026.12.26-abc",
      environment: "production",
    }),
  });
  expect(created.status).toBe(201);

  const listed = await admin.app.request(
    "/api/v1/check-ins?component=hub-server&release=2026.12.26-abc",
  );
  expect(listed.status).toBe(200);
  const body = CheckInListResponseSchema.parse(await listed.json());
  expect(body.items).toHaveLength(1);
  expect(body.items[0]?.component).toBe("hub-server");
  expect(body.items[0]?.release).toBe("2026.12.26-abc");
  expect(body.items[0]?.projectSlug).toBe("hub");
});

test("synthetic self-test events return proof and stay out of issues and alerts", async () => {
  const repo = createInMemoryErrorsRepository();
  const project = await repo.createProject({
    name: "Scout",
    slug: "scout",
    alertOnNewIssue: true,
    alertOnRegression: true,
    retentionMaxEvents: 200,
  });
  const ingest = createIngestApp({ repo });
  const admin = createAdminServer({
    repo,
    trackerClient: null,
    trackerCreationEnabled: () => Promise.resolve(false),
  });

  const envelope = buildEnvelope({
    event_id: "selftest-event-1",
    release: "scout@1.4.0",
    environment: "production",
    tags: {
      errors_self_test: "true",
      component: "scout-worker",
    },
    contexts: {
      trace: { trace_id: "0af7651916cd43dd8448eb211c80319c" },
    },
    exception: {
      values: [
        {
          type: "Error",
          value: "synthetic pipeline check",
          stacktrace: {
            frames: [
              {
                filename: "src/worker.ts",
                function: "selfTest",
                lineno: 12,
                colno: 3,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  });

  const resp = await ingest.request(`/api/${String(project.id)}/envelope`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${project.publicKey}`,
    },
    body: envelope,
  });
  expect(resp.status).toBe(200);
  const json = SelfTestIngestResponseSchema.parse(await resp.json());
  expect(json.syntheticTest).toBe(true);
  expect(json.verified).toBe(true);
  expect(json.verification.component).toBe("scout-worker");
  expect(json.verification.release).toBe("scout@1.4.0");
  expect(json.verification.receivedFields.hasException).toBe(true);
  expect(json.verification.receivedFields.hasTraceId).toBe(true);
  expect(json.verification.receivedFields.hasRelease).toBe(true);

  const issues = await repo.listIssues({
    sort: "last_seen",
    order: "desc",
    limit: 50,
  });
  expect(issues.items).toHaveLength(0);
  const outbox = await repo.claimPendingOutbox(10);
  expect(outbox).toHaveLength(0);

  const proofsResp = await admin.app.request(
    "/api/v1/self-tests?component=scout-worker&release=scout@1.4.0",
  );
  expect(proofsResp.status).toBe(200);
  const proofs = SelfTestListResponseSchema.parse(await proofsResp.json());
  expect(proofs.items).toHaveLength(1);
  expect(proofs.items[0]?.eventId).toBe("selftest-event-1");
});

test("uploads source maps by release and symbolicates browser stack frames", async () => {
  const repo = createInMemoryErrorsRepository();
  const project = await repo.createProject({
    name: "Web",
    slug: "web",
    alertOnNewIssue: false,
    alertOnRegression: false,
    retentionMaxEvents: 200,
  });
  const ingest = createIngestApp({ repo });
  const admin = createAdminServer({
    repo,
    machineToken: "map-token",
    trackerClient: null,
    trackerCreationEnabled: () => Promise.resolve(false),
  });

  const unauth = await admin.app.request("/api/v1/source-maps", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project: "web",
      release: "web@2.0.0",
      fileUrl: "/assets/checkout.min.js",
      map: SAMPLE_SOURCE_MAP,
    }),
  });
  expect(unauth.status).toBe(401);

  const bad = await admin.app.request("/api/v1/source-maps", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer map-token",
    },
    body: JSON.stringify({
      project: "web",
      release: "web@2.0.0",
      fileUrl: "/assets/checkout.min.js",
      map: { version: 2 },
    }),
  });
  expect(bad.status).toBe(400);

  const uploaded = await admin.app.request("/api/v1/source-maps", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer map-token",
    },
    body: JSON.stringify({
      project: "web",
      release: "web@2.0.0",
      fileUrl: "/assets/checkout.min.js",
      map: SAMPLE_SOURCE_MAP,
    }),
  });
  expect(uploaded.status).toBe(201);

  const envelope = buildEnvelope({
    event_id: "browser-evt-1",
    release: "web@2.0.0",
    environment: "production",
    platform: "javascript",
    exception: {
      values: [
        {
          type: "Error",
          value: "missing order id",
          stacktrace: {
            frames: [
              {
                filename: "https://shop.sjer.red/assets/checkout.min.js",
                function: "a",
                lineno: 1,
                colno: 1,
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  });
  const ingestResp = await ingest.request(
    `/api/${String(project.id)}/envelope`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${project.publicKey}`,
      },
      body: envelope,
    },
  );
  expect(ingestResp.status).toBe(200);

  const eventResp = await admin.app.request("/api/v1/events/browser-evt-1");
  expect(eventResp.status).toBe(200);
  const detail = EventDetailSchema.parse(await eventResp.json());
  const frame = detail.exceptions[0]?.frames[0];
  expect(frame?.filename).toBe("src/checkout.tsx");
  expect(frame?.function).toBe("submitOrder");
  expect(frame?.lineno).toBe(3);
  expect(frame?.contextLine).toBe("    throw new Error('missing order id');");
  expect(detail.stacktraceMd).toContain("src/checkout.tsx:3");
  expect(detail.stacktraceMd).toContain("submitOrder");
});
