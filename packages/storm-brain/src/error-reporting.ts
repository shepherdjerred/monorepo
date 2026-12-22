import type { BunOptions, ErrorEvent } from "@sentry/bun";
import {
  privateServerErrorOptions,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";

const REDACTED_MESSAGE = "Storm brain error (details redacted)";
const SAFE_FLOWS = new Set([
  "classify",
  "triage",
  "moderate",
  "welcome",
  "http",
]);

export function sanitizeBrainError(event: ErrorEvent): ErrorEvent {
  const rawFlow = event.tags?.["flow"];
  const safeFlow =
    typeof rawFlow === "string" && SAFE_FLOWS.has(rawFlow)
      ? rawFlow
      : undefined;
  const sanitized = sanitizeServerError(event, REDACTED_MESSAGE);
  if (safeFlow !== undefined) {
    sanitized.tags = { flow: safeFlow };
  }
  return sanitized;
}

export function createBrainErrorOptions(environment: string): BunOptions {
  return {
    ...privateServerErrorOptions(environment, REDACTED_MESSAGE),
    beforeSend: (event: ErrorEvent) => sanitizeBrainError(event),
  };
}
