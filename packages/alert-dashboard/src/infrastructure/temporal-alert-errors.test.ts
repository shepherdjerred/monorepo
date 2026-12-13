import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AlertFingerprintSchema,
  AlertmanagerWebhookSchema,
} from "#shared/schema";
import { createTemporalAlertErrors } from "#infrastructure/temporal-alert-errors";

function webhook(
  status: "firing" | "resolved" = "firing",
  startsAt = "2026-01-01T00:00:00Z",
) {
  return AlertmanagerWebhookSchema.parse({
    version: "4",
    groupKey: "private-group",
    truncatedAlerts: 0,
    status,
    receiver: "hub",
    groupLabels: {},
    commonLabels: {},
    commonAnnotations: {},
    externalURL: "https://example.test",
    alerts: [
      {
        status,
        startsAt,
        endsAt: "2026-01-01T01:00:00Z",
        fingerprint: "secret-fingerprint",
        generatorURL: "https://example.test/private",
        labels: {
          alertname: "TemporalWorkflowTaskFailing",
          workflow_type: "private-workflow",
        },
        annotations: { description: "private exception and payload" },
      },
    ],
  });
}

function accepted(body: string): Response {
  const event = z
    .object({ event_id: z.string() })
    .parse(JSON.parse(body.split("\n")[2] ?? "") as unknown);
  return Response.json({ id: event.event_id });
}

describe("Temporal task alert forwarding", () => {
  it("uses the same event id for repeats, ignores resolution, and sends a new id on refiring", async () => {
    const bodies: string[] = [];
    const send = async (_url: URL, options: { body: string }) => {
      bodies.push(options.body);
      return accepted(options.body);
    };
    const report = createTemporalAlertErrors(
      "http://publickey@errors.test/12",
      send,
    );
    await report(webhook());
    await report(webhook());
    await report(webhook("resolved"));
    await report(webhook("firing", "2026-01-02T00:00:00Z"));
    expect(bodies).toHaveLength(3);
    const events = bodies.map((body) =>
      z
        .object({ event_id: z.string(), message: z.string() })
        .parse(JSON.parse(body.split("\n")[2] ?? "") as unknown),
    );
    expect(events[0]?.event_id).toBe(events[1]?.event_id);
    expect(events[2]?.event_id).not.toBe(events[0]?.event_id);
    expect(events[0]?.message).toBe("Temporal workflow tasks are failing");
    expect(bodies.join("\n")).not.toMatch(/private-|secret-fingerprint/u);
  });

  it("rejects an invalid destination and ignores unrelated alerts", async () => {
    expect(() =>
      createTemporalAlertErrors("https://key@errors.test/40"),
    ).toThrow("Invalid Temporal Errors DSN");
    let calls = 0;
    const send = async () => {
      calls++;
      return new Response("unused");
    };
    const payload = webhook();
    const alert = payload.alerts[0];
    if (alert === undefined) throw new Error("missing alert fixture");
    alert.labels["alertname"] = "OtherAlert";
    await createTemporalAlertErrors(
      "https://key@errors.test/12",
      send,
    )(payload);
    expect(calls).toBe(0);
  });

  it("uses a fixed message for nondeterministic tasks", async () => {
    let body = "";
    const send = async (_url: URL, options: { body: string }) => {
      body = options.body;
      return accepted(options.body);
    };
    const payload = webhook();
    const alert = payload.alerts[0];
    if (alert === undefined) throw new Error("missing alert fixture");
    alert.labels["alertname"] = "TemporalWorkflowNondeterministic";
    await createTemporalAlertErrors(
      "https://key@errors.test/12",
      send,
    )(payload);
    expect(body).toContain("Temporal workflow tasks are nondeterministic");
    expect(body).not.toContain("private-workflow");
  });

  it("retries a failed send on a later delivery with the same event id", async () => {
    const bodies: string[] = [];
    const send = async (_url: URL, options: { body: string }) => {
      bodies.push(options.body);
      return bodies.length === 1
        ? new Response(null, { status: 503 })
        : accepted(options.body);
    };
    const report = createTemporalAlertErrors(
      "http://publickey@errors.test/12",
      send,
    );
    await expect(report(webhook())).rejects.toThrow(
      "Temporal Errors ingestion failed",
    );
    await report(webhook());
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("rejects ignored, mismatched and oversized success acknowledgements", async () => {
    for (const body of [
      JSON.stringify({ id: null }),
      JSON.stringify({ id: "other" }),
      "x".repeat(4097),
    ]) {
      const report = createTemporalAlertErrors(
        "http://publickey@errors.test/12",
        async () => new Response(body),
      );
      await expect(report(webhook())).rejects.toThrow(
        "Temporal Errors acknowledgement invalid",
      );
    }
  });

  it("rejects redirects instead of forwarding envelopes to a different endpoint", async () => {
    let redirectedRequests = 0;
    const target = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        redirectedRequests++;
        return new Response("ok");
      },
    });
    const origin = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return Response.redirect(
          `http://127.0.0.1:${String(target.port)}/elsewhere`,
          307,
        );
      },
    });
    try {
      const report = createTemporalAlertErrors(
        `http://publickey@127.0.0.1:${String(origin.port)}/12`,
      );
      await expect(report(webhook())).rejects.toThrow();
      expect(redirectedRequests).toBe(0);
    } finally {
      await origin.stop(true);
      await target.stop(true);
    }
  });

  it("caps each delivery and rotates through a larger alert group", async () => {
    const ids = new Set<string>();
    const send = async (_url: URL, options: { body: string }) => {
      const event = z
        .object({ event_id: z.string() })
        .parse(JSON.parse(options.body.split("\n")[2] ?? "") as unknown);
      ids.add(event.event_id);
      return accepted(options.body);
    };
    const payload = webhook();
    const source = payload.alerts[0];
    if (source === undefined) throw new Error("missing alert fixture");
    payload.alerts = Array.from({ length: 40 }, (_, i) => ({
      ...source,
      fingerprint: AlertFingerprintSchema.parse(String(i)),
    }));
    const report = createTemporalAlertErrors(
      "http://publickey@errors.test/12",
      send,
    );
    await report(payload);
    expect(ids.size).toBe(32);
    await report(payload);
    expect(ids.size).toBe(40);
  });
});
