import * as Sentry from "@sentry/bun";
import { expect, test } from "vitest";
import { z } from "zod";
import { prepareWorkerError } from "#observability/worker-error-event.ts";
import { reportFailedDeliveryJob } from "./job-reporting.ts";

const DeliveryJobEventSchema = z.object({
  event_id: z.string(),
  exception: z.object({
    values: z.array(z.object({ type: z.string(), value: z.string() })),
  }),
  fingerprint: z.array(z.string()).optional(),
  tags: z.record(z.string(), z.string()).optional(),
});

test("SDK sends the failure with a stable retry ID and shared grouping", async () => {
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
      beforeSend: prepareWorkerError,
    });
    const receipt = {
      namespace: "delivery-worker-jobs" as const,
      name: "stage-1",
      uid: "99999999-9999-4999-8999-999999999999",
      specFingerprint: "hash",
      requestId: "request-1",
    };
    const message = "Delivery Job failed\nerror: DB_PASSWORD=aaaa rejected";
    // A retry reads the same Job again and builds a new error.
    reportFailedDeliveryJob(receipt, "test", new Error(message));
    reportFailedDeliveryJob(receipt, "test", new Error(message));
    reportFailedDeliveryJob(
      { ...receipt, uid: "88888888-8888-4888-8888-888888888888" },
      "test",
      new Error("another"),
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
    expect(events[0]?.exception.values).toEqual([
      {
        type: "Error",
        value: "Delivery Job failed\nerror: DB_PASSWORD=[REDACTED] rejected",
      },
    ]);
    expect(events[0]?.tags).toEqual({
      component: "delivery-stage-job",
      recipe: "test",
      job: "stage-1",
      requestId: "request-1",
    });
    expect(events[2]?.fingerprint).toEqual(events[0]?.fingerprint);
    expect(bodies.join("\n")).not.toContain("aaaa");
  } finally {
    await Sentry.close(2000);
    await ingest.stop();
  }
});
