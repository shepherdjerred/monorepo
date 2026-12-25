import { createHash } from "node:crypto";
import type { Context } from "hono";
import type { AnalyticsMetrics } from "#infrastructure/metrics.ts";
import { MAX_CAPTURE_BODY_BYTES } from "#shared/ingest-contract.ts";

const DEFAULT_TRACKER_PLACEHOLDER =
  "/* @shepherdjerred/analytics tracker placeholder */\n(function(){window.__sjAnalyticsReady=true;})();\n";

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds the size limit.");
  }
}

export function extractClientIp(c: Context): string {
  const cfIp = c.req.header("CF-Connecting-IP")?.trim();
  if (cfIp !== undefined && cfIp.length > 0) return cfIp;
  const forwarded = c.req.header("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded !== undefined && forwarded.length > 0) return forwarded;
  const realIp = c.req.header("X-Real-IP")?.trim();
  return realIp !== undefined && realIp.length > 0 ? realIp : "unknown";
}

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const contentLengthRaw = request.headers.get("Content-Length")?.trim();
  if (
    contentLengthRaw !== undefined &&
    /^\d+$/u.test(contentLengthRaw) &&
    Number.parseInt(contentLengthRaw, 10) > maxBytes
  ) {
    throw new PayloadTooLargeError();
  }
  if (request.body === null) return "";

  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of request.body) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new PayloadTooLargeError();
    chunks.push(chunk);
  }
  const combined = new Uint8Array(total);
  let cursor = 0;
  for (const part of chunks) {
    combined.set(part, cursor);
    cursor += part.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export function applyOriginValidatedCors(
  c: Context,
  allowedOrigins: ReadonlySet<string>,
): { readonly originAllowed: boolean; readonly hasOrigin: boolean } {
  const origin = c.req.header("Origin")?.trim();
  if (origin === undefined || origin.length === 0) {
    return { originAllowed: true, hasOrigin: false };
  }
  c.header("Vary", "Origin");
  if (allowedOrigins.has(origin.toLowerCase())) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Methods", "POST, OPTIONS");
    c.header(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Analytics-Token",
    );
    c.header("Access-Control-Max-Age", "86400");
    return { originAllowed: true, hasOrigin: true };
  }
  return { originAllowed: false, hasOrigin: true };
}

export async function decodeJsonRequest(
  c: Context,
  metrics: AnalyticsMetrics,
  sourceLabel: string,
  maxBytes = MAX_CAPTURE_BODY_BYTES,
): Promise<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly response: Response }
> {
  let rawText: string;
  try {
    rawText = await readBoundedText(c.req.raw, maxBytes);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      metrics.ingestEventsTotal.inc({
        status: "rejected",
        source: sourceLabel,
      });
      return {
        ok: false,
        response: c.json({ error: "payload_too_large" }, 413),
      };
    }
    throw error;
  }
  if (rawText.trim().length === 0) {
    metrics.ingestEventsTotal.inc({ status: "rejected", source: sourceLabel });
    return { ok: false, response: c.json({ error: "invalid_json" }, 400) };
  }
  try {
    return { ok: true, value: JSON.parse(rawText) };
  } catch {
    metrics.ingestEventsTotal.inc({ status: "rejected", source: sourceLabel });
    return { ok: false, response: c.json({ error: "invalid_json" }, 400) };
  }
}

export async function resolveTrackerBundle(options: {
  readonly trackerScript?: string | undefined;
  readonly trackerBundlePath?: string | undefined;
}): Promise<{ readonly body: string; readonly etag: string }> {
  let body = options.trackerScript ?? DEFAULT_TRACKER_PLACEHOLDER;
  if (
    options.trackerScript === undefined &&
    options.trackerBundlePath !== undefined
  ) {
    const file = Bun.file(options.trackerBundlePath);
    if (await file.exists()) body = await file.text();
  }
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
  return { body, etag: `"${digest}"` };
}
