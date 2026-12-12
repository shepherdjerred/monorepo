import { z } from "zod";
import type { AlertmanagerWebhookSchema } from "#shared/schema";
import { instantTextToEpochNanoseconds } from "#shared/time";

type Webhook = z.infer<typeof AlertmanagerWebhookSchema>;
type Fetch = (
  url: URL,
  options: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
    redirect: "error";
  },
) => Promise<Response>;
const NAMES = new Set([
  "TemporalWorkflowTaskFailing",
  "TemporalWorkflowNondeterministic",
]);
const MAX_ALERTS = 32;
const MAX_ACK_BYTES = 4096;
const AckSchema = z.object({ id: z.string() });

async function verifyAcknowledgement(
  response: Response,
  eventId: string,
): Promise<void> {
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    throw new Error("Temporal Errors ingestion failed");
  }
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_ACK_BYTES)
        throw new Error("Temporal Errors acknowledgement invalid");
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
    const acknowledgement = AckSchema.safeParse(JSON.parse(text) as unknown);
    if (!acknowledgement.success || acknowledgement.data.id !== eventId) {
      throw new Error("Temporal Errors acknowledgement invalid");
    }
  } catch {
    throw new Error("Temporal Errors acknowledgement invalid");
  }
}

/** Best effort: Errors deduplicates a stable event id; Alertmanager repeats are retry opportunities. */
export function createTemporalAlertErrors(dsn: string, send: Fetch = fetch) {
  const url = new URL(dsn);
  const project = /^\/(\d+)\/?$/u.exec(url.pathname)?.[1];
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !url.username ||
    project !== "12" ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid Temporal Errors DSN");
  }
  const endpoint = new URL(`/api/${project}/envelope/`, url);
  endpoint.username = "";
  endpoint.password = "";
  let running = false;
  let offset = 0;
  return async (payload: Webhook): Promise<void> => {
    if (running) return;
    const alerts = payload.alerts.filter(
      (alert) =>
        alert.status === "firing" && NAMES.has(alert.labels["alertname"] ?? ""),
    );
    if (alerts.length === 0) return;
    running = true;
    try {
      const selected = Array.from(
        { length: Math.min(alerts.length, MAX_ALERTS) },
        (_, i) => alerts[(offset + i) % alerts.length],
      );
      offset = (offset + selected.length) % alerts.length;
      for (const alert of selected) {
        if (alert === undefined) continue;
        const hasher = new Bun.CryptoHasher("sha256");
        hasher.update(
          `temporal-alert\0${alert.fingerprint}\0${instantTextToEpochNanoseconds(alert.startsAt).toString()}`,
        );
        const eventId = hasher.digest("hex").slice(0, 32);
        const message =
          alert.labels["alertname"] === "TemporalWorkflowNondeterministic"
            ? "Temporal workflow tasks are nondeterministic"
            : "Temporal workflow tasks are failing";
        const body = [
          JSON.stringify({ event_id: eventId, dsn }),
          JSON.stringify({ type: "event" }),
          JSON.stringify({ event_id: eventId, level: "error", message }),
        ].join("\n");
        const response = await send(endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-sentry-envelope" },
          body,
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        await verifyAcknowledgement(response, eventId);
      }
    } finally {
      running = false;
    }
  };
}
