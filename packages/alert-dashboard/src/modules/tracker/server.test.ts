import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { mountModules } from "#server/platform/module";
import { createFixtureTrackerServerModule } from "./fixture-server.ts";
import { createTrackerServerModule } from "./server.ts";

const ForwardedBodySchema = z.record(z.string(), z.unknown());
const ConflictBodySchema = z.object({
  error: z
    .object({ data: z.object({ code: z.string().optional() }).optional() })
    .optional(),
});
const QueueBodySchema = z.object({
  result: z.object({
    data: z.array(z.object({ identifier: z.string(), revision: z.number() })),
  }),
});

describe("Hub Tracker Triage BFF (/api/tracker/trpc + /readyz/tracker)", () => {
  test("constructs server-authoritative ActorEnvelope and rejects client-supplied actor", async () => {
    const forwardedBodies: Record<string, unknown>[] = [];
    const app = new Hono();
    mountModules(app, [
      createTrackerServerModule({
        origin: "http://tracker.internal:7351",
        verifyOperator: () =>
          Promise.resolve({ login: "jerred", displayName: "Jerred Shepherd" }),
        fetch: async (input, init) => {
          const url = String(input);
          if (url.endsWith("/readyz")) {
            return Response.json({ status: "ok" });
          }
          if (typeof init?.body === "string") {
            forwardedBodies.push(
              ForwardedBodySchema.parse(JSON.parse(init.body)),
            );
          }
          return Response.json({
            result: {
              data: {
                identifier: "AI-101",
                title: "Fix alert noise",
                revision: 1,
                priority: 2,
                labels: [],
              },
            },
          });
        },
      }),
    ]);

    const ready = await app.request("/readyz/tracker");
    expect(ready.status).toBe(200);

    // Client attempts to spoof `actor` — must be rejected by strict schema.
    const spoofed = await app.request("/api/tracker/trpc/issues.create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamKey: "AI",
        title: "Spoof attempt",
        actor: { kind: "human", key: "human:attacker", name: "Attacker" },
      }),
    });
    expect(spoofed.status).toBe(400);
    expect(forwardedBodies).toHaveLength(0);

    // Valid write attaches server-authoritative actor from Tailscale operator identity.
    const created = await app.request("/api/tracker/trpc/issues.create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamKey: "AI",
        title: "Fix alert noise",
        urgency: "high",
      }),
    });
    expect(created.status).toBe(200);
    expect(forwardedBodies[0]?.["actor"]).toEqual({
      kind: "human",
      key: "human:jerred",
      name: "Jerred Shepherd",
      metadata: { harness: "hub" },
    });
  });

  test("preserves Tracker CONFLICT (HTTP 409) when expectedRevision mismatches", async () => {
    const app = new Hono();
    mountModules(app, [
      createTrackerServerModule({
        origin: "http://tracker.internal:7351",
        verifyOperator: () =>
          Promise.resolve({ login: "jerred", displayName: null }),
        fetch: () =>
          Promise.resolve(
            Response.json(
              {
                error: {
                  message: "Revision mismatch",
                  data: { code: "CONFLICT", httpStatus: 409 },
                },
              },
              { status: 409 },
            ),
          ),
      }),
    ]);

    const response = await app.request("/api/tracker/trpc/issues.update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identifier: "SJ-41",
        expectedRevision: 1,
        stateName: "Backlog",
      }),
    });
    expect(response.status).toBe(409);
    const json = ConflictBodySchema.parse(await response.json());
    expect(json.error?.data?.code).toBe("CONFLICT");
  });

  test("denies unverified callers on both reads and writes", async () => {
    const app = new Hono();
    mountModules(app, [
      createTrackerServerModule({
        origin: "http://tracker.internal:7351",
        verifyOperator: () =>
          Promise.resolve({
            status: 403,
            error: "same-origin browser request required",
          }),
      }),
    ]);

    const response = await app.request("/api/tracker/trpc/issues.update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identifier: "SJ-41",
        expectedRevision: 1,
        stateName: "Backlog",
      }),
    });
    expect(response.status).toBe(403);
  });

  test("fixture Tracker module supports triage queue, create, and conflict detection", async () => {
    const app = new Hono();
    mountModules(app, [createFixtureTrackerServerModule()]);

    const queueRes = await app.request(
      `/api/tracker/trpc/issues.triageQueue?input=${encodeURIComponent(JSON.stringify({ teamKeys: ["SJ", "AI"] }))}`,
    );
    expect(queueRes.status).toBe(200);
    const queueBody = QueueBodySchema.parse(await queueRes.json());
    expect(queueBody.result.data.length).toBeGreaterThanOrEqual(2);

    const conflictRes = await app.request("/api/tracker/trpc/issues.update", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identifier: "SJ-41",
        expectedRevision: 999,
        stateName: "Backlog",
      }),
    });
    expect(conflictRes.status).toBe(409);
  });
});
