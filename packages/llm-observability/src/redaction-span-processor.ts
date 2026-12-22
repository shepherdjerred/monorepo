import type { AttributeValue, Context } from "@opentelemetry/api";
import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { redactSecrets } from "./redact.ts";

/**
 * Span attribute keys that hold LLM prompt, completion, or tool bodies.
 * Every matching attribute is secret-redacted before export so credentials
 * embedded in prompts or tool output never reach Tempo unchanged.
 */
export const BODY_ATTR_KEYS = [
  // OTel GenAI semconv
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.input.tools",
  // Codex tool I/O
  "gen_ai.tool.stdout",
  "gen_ai.tool.stderr",
  // Vercel AI SDK legacy attribute names
  "ai.prompt.messages",
  "ai.prompt",
  "ai.response.text",
  "ai.response.object",
  "ai.value",
  "ai.values",
  "ai.embedding",
  "ai.embeddings",
] as const;

const BODY_ATTR_SET: ReadonlySet<string> = new Set(BODY_ATTR_KEYS);

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function redactBodyString(value: string): string {
  const parsed = safeJsonParse(value);
  const redacted = redactSecrets(parsed);
  return typeof redacted === "string" && parsed === value
    ? redacted
    : JSON.stringify(redacted);
}

function hasLlmBodyAttributes(span: ReadableSpan): boolean {
  for (const key of BODY_ATTR_KEYS) {
    if (span.attributes[key] !== undefined) return true;
  }
  return false;
}

function redactBodyAttributes(
  attributes: ReadableSpan["attributes"],
): Record<string, AttributeValue> {
  const result: Record<string, AttributeValue> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined) continue;
    if (typeof value === "string" && BODY_ATTR_SET.has(key)) {
      result[key] = redactBodyString(value);
    } else if (
      Array.isArray(value) &&
      BODY_ATTR_SET.has(key) &&
      value.every((element) => typeof element === "string")
    ) {
      result[key] = value.map((element) => redactBodyString(element));
    } else {
      result[key] = value;
    }
  }
  return result;
}

function copySpanWithAttributes(
  span: ReadableSpan,
  attributes: Record<string, AttributeValue>,
): ReadableSpan {
  const common = {
    name: span.name,
    kind: span.kind,
    spanContext: () => span.spanContext(),
    startTime: span.startTime,
    endTime: span.endTime,
    status: span.status,
    attributes,
    links: span.links,
    events: span.events,
    duration: span.duration,
    ended: span.ended,
    resource: span.resource,
    instrumentationScope: span.instrumentationScope,
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
  return span.parentSpanContext === undefined
    ? common
    : { ...common, parentSpanContext: span.parentSpanContext };
}

/**
 * Redaction-only SpanProcessor that masks secrets in LLM body attributes
 * before forwarding spans to the downstream exporter (e.g. BatchSpanProcessor -> Tempo).
 */
export class LlmRedactionSpanProcessor implements SpanProcessor {
  private readonly inner: SpanProcessor;

  constructor(inner: SpanProcessor) {
    this.inner = inner;
  }

  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    if (!hasLlmBodyAttributes(span)) {
      this.inner.onEnd(span);
      return;
    }
    const redacted = redactBodyAttributes(span.attributes);
    this.inner.onEnd(copySpanWithAttributes(span, redacted));
  }

  async shutdown(): Promise<void> {
    await this.inner.shutdown();
  }

  async forceFlush(): Promise<void> {
    await this.inner.forceFlush();
  }
}

export function buildRedactionSpanProcessor(
  inner: SpanProcessor,
): SpanProcessor {
  return new LlmRedactionSpanProcessor(inner);
}
