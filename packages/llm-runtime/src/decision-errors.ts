import { redactSecrets } from "@shepherdjerred/llm-observability";
import { z } from "zod";
import type { DecisionWireUsage } from "./decision-schemas.ts";
import { gatewayBudgetExceededIn } from "./gateway-denial.ts";

const MAX_ERROR_DETAIL_CHARS = 240;

export type DecisionErrorKind = "http" | "transport" | "parse" | "aborted";

export class DecisionApiError extends Error {
  readonly kind: DecisionErrorKind;
  readonly status?: number | undefined;
  readonly retryAfter?: string | undefined;
  readonly quotaExhausted: boolean;
  readonly usage?: DecisionWireUsage | undefined;

  constructor(
    message: string,
    options: {
      readonly kind: DecisionErrorKind;
      readonly status?: number | undefined;
      readonly retryAfter?: string | undefined;
      readonly quotaExhausted?: boolean;
      readonly usage?: DecisionWireUsage | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "DecisionApiError";
    this.kind = options.kind;
    this.status = options.status;
    this.retryAfter = options.retryAfter;
    this.quotaExhausted = options.quotaExhausted ?? false;
    this.usage = options.usage;
  }
}

const ProviderErrorBodySchema = z.looseObject({
  error: z.looseObject({ message: z.string().optional() }).optional(),
});

const quotaCodes = new Set<unknown>([
  "api_key_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "credit_balance_exhausted",
  "insufficient_quota",
  "billing_hard_limit_reached",
]);

function sanitizeText(value: string, apiKey: string): string {
  const redacted = redactSecrets(value, [apiKey]);
  const text = (typeof redacted === "string" ? redacted : String(redacted))
    .replaceAll(/\s+/g, " ")
    .trim();
  return text.length > MAX_ERROR_DETAIL_CHARS
    ? `${text.slice(0, MAX_ERROR_DETAIL_CHARS)}...`
    : text;
}

export function sanitizeDecisionErrorBody(input: {
  readonly rawBody: string;
  readonly apiKey: string;
  readonly status: number;
  readonly url: string;
  readonly retryAfter: string | undefined;
}) {
  const { rawBody, apiKey, status, url, retryAfter } = input;
  let candidate = rawBody;
  let quotaCode = false;
  try {
    const error = ProviderErrorBodySchema.safeParse(JSON.parse(rawBody)).data
      ?.error;
    candidate = error?.message ?? rawBody;
    quotaCode =
      quotaCodes.has(error?.["code"]) || quotaCodes.has(error?.["type"]);
  } catch {
    // Raw text body; sanitize directly below.
  }
  if (status === 429) {
    const gatewayBudget = gatewayBudgetExceededIn(rawBody, {
      url,
      retryAfter,
    });
    if (gatewayBudget !== undefined) {
      return {
        detail: sanitizeText(gatewayBudget.message, apiKey),
        quotaExhausted: true,
        cause: gatewayBudget,
      };
    }
    const quotaExhausted =
      quotaCode ||
      candidate.trim() === "Your API project has reached its spend limit." ||
      candidate.trim() ===
        "Your project has reached its configured enforced spend limit.";
    return {
      detail: quotaExhausted ? "quota exhausted" : "",
      quotaExhausted,
      cause: undefined,
    };
  }
  return {
    detail: sanitizeText(candidate, apiKey),
    quotaExhausted: false,
    cause: undefined,
  };
}
