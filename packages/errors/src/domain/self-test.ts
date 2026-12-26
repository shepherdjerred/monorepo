import { z } from "zod";
import type { NormalizedSentryEvent } from "#domain/envelope-normalize.ts";
import type { SelfTestReceivedFields } from "#shared/verification-contract.ts";

/** Tag marking an envelope as a synthetic self-test (excluded from issues and alerts). */
export const SELF_TEST_TAG = "errors_self_test";

const TraceContextSchema = z.object({
  trace_id: z.string().trim().min(1),
});

function nonEmpty(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isTruthyTag(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

export function isSyntheticTestEvent(event: NormalizedSentryEvent): boolean {
  return (
    isTruthyTag(event.tags[SELF_TEST_TAG]) ||
    isTruthyTag(event.tags["self_test"])
  );
}

function extractTraceId(contexts: Record<string, unknown>): string | null {
  const parsed = TraceContextSchema.safeParse(contexts["trace"]);
  return parsed.success ? parsed.data.trace_id : null;
}

export type ExtractedSelfTestProof = {
  readonly component: string;
  readonly release: string;
  readonly environment: string;
  readonly receivedFields: SelfTestReceivedFields;
};

export function extractSelfTestProof(
  event: NormalizedSentryEvent,
): ExtractedSelfTestProof {
  const componentTag =
    nonEmpty(event.tags["component"]) ?? nonEmpty(event.tags["service"]);
  const releaseVal = nonEmpty(event.release);
  const envVal = nonEmpty(event.environment);
  const hasException = event.exceptions.length > 0;
  const hasStacktrace = event.exceptions.some((exc) => exc.frames.length > 0);
  const hasMessage =
    nonEmpty(event.message) !== undefined ||
    event.exceptions.some((exc) => exc.value.trim().length > 0);

  return {
    component: componentTag ?? "unknown",
    release: releaseVal ?? "unknown",
    environment: envVal ?? "production",
    receivedFields: {
      hasException,
      hasMessage,
      hasRelease: releaseVal !== undefined,
      hasEnvironment: envVal !== undefined,
      hasComponent: componentTag !== undefined,
      hasTraceId: extractTraceId(event.contexts) !== null,
      hasStacktrace,
      tagKeys: Object.keys(event.tags).sort((a, b) => a.localeCompare(b)),
    },
  };
}
