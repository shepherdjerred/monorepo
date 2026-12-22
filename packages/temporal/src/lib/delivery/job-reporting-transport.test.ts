import * as Sentry from "@sentry/bun";
import { expect, test } from "vitest";
import { z } from "zod";
import { sanitizeWorkerError } from "#observability/sanitize-error.ts";
import { reportFailedDeliveryJob } from "./job-reporting.ts";

const DeliveryJobEventSchema = z.object({
  event_id: z.string(),
  message: z.string(),
  fingerprint: z.array(z.string()).optional(),
  tags: z.record(z.string(), z.string()).optional(),
});

test("SDK sends bounded events with a stable retry ID and shared grouping", async () => {
  const bodies: string[] = [];
  const ingest = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      return Response.json({});
    },
  });
  try {
    Sentry.init({
      dsn: `http://public@127.0.0.1:${String(ingest.port)}/12`,
      defaultIntegrations: false,
      enableOpenTelemetrySetup: false,
      beforeSend: sanitizeWorkerError,
    });
    const receipt = {
      namespace: "delivery-worker-jobs" as const,
      name: "private-name",
      uid: "99999999-9999-4999-8999-999999999999",
      specFingerprint: "private-fingerprint",
      requestId: "private-request",
    };
    const failure = new Error("private-failure");
    reportFailedDeliveryJob(receipt, "test", failure);
    reportFailedDeliveryJob(receipt, "test", failure);
    reportFailedDeliveryJob(
      { ...receipt, uid: "88888888-8888-4888-8888-888888888888" },
      "test",
      new Error("private-other"),
    );
    await Sentry.flush(2000);
    expect(bodies).toHaveLength(3);
    const events = bodies.map((body) =>
      DeliveryJobEventSchema.parse(
        JSON.parse(body.trim().split("\n").at(-1) ?? ""),
      ),
    );
    expect(events[0]?.event_id).toBe(events[1]?.event_id);
    expect(events[0]?.event_id).not.toBe(events[2]?.event_id);
    expect(events[0]?.message).toBe("Delivery stage Job failed");
    expect(events[0]?.tags).toEqual({
      component: "delivery-stage-job",
      recipe: "test",
    });
    expect(events[2]?.message).toBe(events[0]?.message);
    expect(events[0]?.fingerprint).toBeUndefined();
    expect(bodies.join("\n")).not.toContain("private-");
  } finally {
    await Sentry.close(2000);
    await ingest.stop();
  }
});
