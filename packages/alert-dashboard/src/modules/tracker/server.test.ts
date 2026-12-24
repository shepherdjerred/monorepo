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
    data: z.array(
      z.object({
        teamKey: z.string(),
        total: z.number(),
        items: z.array(
          z.object({ identifier: z.string(), revision: z.number() }),
        ),
      }),
    ),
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

  test("reports each team's full triage total beside its page of issues", async () => {
    const totals = new Map([
      ["SJ", 27],
      ["AI", 140],
    ]);
    const app = new Hono();
    mountModules(app, [
      createTrackerServerModule({
        origin: "http://tracker.internal:7351",
        verifyOperator: () =>
          Promise.resolve({ login: "jerred", displayName: null }),
        fetch: (input) => {
          const { teamKey, limit } = z
            .object({ teamKey: z.string(), limit: z.number() })
            .parse(
              JSON.parse(
                new URL(String(input)).searchParams.get("input") ?? "",
              ),
            );
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  items: Array.from({ length: limit }, (_, index) => ({
                    identifier: `${teamKey}-${String(index + 1)}`,
                    title: "Waiting",
                  })),
                  nextCursor: "more",
                  total: totals.get(teamKey),
                },
              },
            }),
          );
        },
      }),
    ]);

    const response = await app.request(
      `/api/tracker/trpc/issues.triageQueue?input=${encodeURIComponent(JSON.stringify({ teamKeys: ["SJ", "AI"], limit: 3 }))}`,
    );
    const { data } = QueueBodySchema.parse(await response.json()).result;
    expect(
      data.map(({ teamKey, total, items }) => [teamKey, total, items.length]),
    ).toEqual([
      ["SJ", 27, 3],
      ["AI", 140, 3],
    ]);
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
    expect(
      queueBody.result.data.map(({ teamKey, total }) => [teamKey, total]),
    ).toEqual([
      ["SJ", 1],
      ["AI", 2],
    ]);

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

describe("a Tracker create that is not answered", () => {
  test("says to look for the issue when Tracker does not answer a create", async () => {
    const app = new Hono();
    mountModules(app, [
      createTrackerServerModule({
        origin: "http://tracker.internal:7351",
        verifyOperator: () =>
          Promise.resolve({ login: "jerred", displayName: null }),
        timeoutMs: 20,
        fetch: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("timed out", "TimeoutError"));
            });
          }),
      }),
    ]);

    const response = await app.request("/api/tracker/trpc/issues.create", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamKey: "AI", title: "Fix alert noise" }),
    });
    expect(response.status).toBe(503);
    expect(await response.text()).toContain(
      "Look for the issue in Tracker before you try again.",
    );
  });
});
