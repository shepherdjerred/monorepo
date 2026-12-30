import { APICallError, RetryError } from "ai";
import { z } from "zod";
import type { RuntimeFetch } from "./types.ts";

/**
 * The gateway refused a model or provider that the workload's key does not
 * allow. Trying again, or trying another key, cannot help: the allowed models
 * are declared in `packages/llm-policy`.
 */
export class GatewayDenialError extends APICallError {
  constructor(
    readonly workload: string,
    readonly model: string,
    detail: string,
    url = "llm-gateway",
  ) {
    super({
      message: `LLM gateway key "${workload}" does not allow model "${model}" (${detail}). Allowed models are declared in packages/llm-policy/src/virtual-keys-desired-state.json.`,
      url,
      requestBodyValues: {},
      statusCode: 403,
      isRetryable: false,
    });
  }
}

/** The wording of `check_key_permissions` in `packages/llm-gateway/src/policy.rs`. */
const DENIAL =
  /virtual key '(?<workload>[^']+)' is not permitted to use (?<kind>model|provider) '(?<target>[^']+)'/u;

/** Find a denial in a gateway response body or message. */
export function gatewayDenialIn(
  text: string,
  model: string,
  url?: string,
): GatewayDenialError | undefined {
  const match = DENIAL.exec(text);
  const { workload, kind, target } = match?.groups ?? {};
  if (match === null || workload === undefined || target === undefined) {
    return undefined;
  }
  return new GatewayDenialError(
    workload,
    kind === "model" ? target : model,
    match[0],
    url,
  );
}

/** The same for an error or any of its causes, however a client wrapped it. */
export function gatewayDenialFrom(
  error: unknown,
  model = "unknown",
): GatewayDenialError | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    if (current instanceof GatewayDenialError) return current;
    const denial = gatewayDenialIn(current.message, model);
    if (denial !== undefined) return denial;
    seen.add(current);
    current = current.cause;
  }
  return undefined;
}

const ModelBodySchema = z.object({ model: z.string() });

/** Google names the model in the path; the others name it in the JSON body. */
function requestedModel(url: string, init: RequestInit | undefined): string {
  if (typeof init?.body === "string") {
    try {
      const body = ModelBodySchema.safeParse(JSON.parse(init.body));
      if (body.success) return body.data.model;
    } catch {
      // Not JSON, so only the path can name a model.
    }
  }
  return /\/models\/([^:/?]+)/u.exec(url)?.[1] ?? "unknown";
}

/**
 * Turn the gateway's refusal into a {@link GatewayDenialError}. The provider
 * SDKs read only their own provider's error shape, so for Anthropic and Google
 * the caller would otherwise see just "Forbidden".
 */
export function rejectGatewayDenials(fetcher: RuntimeFetch): RuntimeFetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status !== 403) return response;
    const url = input instanceof Request ? input.url : input.toString();
    const denial = gatewayDenialIn(
      await response.clone().text(),
      requestedModel(url, init),
      url,
    );
    if (denial !== undefined) throw denial;
    return response;
  };
}

type GatewayBudgetScope = "virtual_key" | "provider" | "global" | "unknown";
type GatewayBudgetPeriod = "daily" | "weekly" | "monthly";

/**
 * The gateway hard-blocked a request because a virtual-key, shared-provider, or
 * shared-global budget reached its hard limit (`HTTP 429`, `code: "budget_exceeded"`).
 * Retrying immediately cannot help until the budget resets or is raised.
 */
export class GatewayBudgetExceededError extends APICallError {
  readonly code = "budget_exceeded" as const;
  readonly scope: GatewayBudgetScope;
  readonly period?: GatewayBudgetPeriod | undefined;
  readonly owner?: string | undefined;
  readonly detail: string;
  readonly retryAfter?: string | undefined;

  constructor(input: {
    readonly scope: GatewayBudgetScope;
    readonly detail: string;
    readonly period?: GatewayBudgetPeriod | undefined;
    readonly owner?: string | undefined;
    readonly retryAfter?: string | undefined;
    readonly url?: string | undefined;
  }) {
    const message =
      input.detail === "budget_exceeded"
        ? "LLM gateway budget exceeded"
        : `LLM gateway budget exceeded (${input.detail})`;
    super({
      message,
      url: input.url ?? "llm-gateway",
      requestBodyValues: {},
      statusCode: 429,
      ...(input.retryAfter === undefined
        ? {}
        : { responseHeaders: { "retry-after": input.retryAfter } }),
      isRetryable: false,
    });
    this.name = "GatewayBudgetExceededError";
    this.scope = input.scope;
    this.period = input.period;
    this.owner = input.owner;
    this.detail = input.detail;
    this.retryAfter = input.retryAfter;
  }
}

const POLICY_BUDGET =
  /(?<period>daily|weekly|monthly) budget hard limit \(\$(?<limit>\d+(?:\.\d+)?)\) reached for (?<owner>key '(?<key>[^']+)'|provider '(?<provider>[^']+)'|all providers)(?: \(spent \$(?<spent>\d+(?:\.\d+)?)\))?/u;
const BATCH_BUDGET =
  /Anthropic batch estimate \$(?<estimate>\d+(?:\.\d+)?) exceeds remaining (?<scope>virtual_key|provider|global) budget \$(?<remaining>\d+(?:\.\d+)?)/u;
const BUDGET_CODE_PATTERN = /\bbudget_exceeded\b/iu;
const BUDGET_PREFIX_PATTERN = /\bbudget exceeded:\s*\S/iu;
const GatewayErrorEnvelopeSchema = z.looseObject({
  error: z
    .looseObject({
      code: z.unknown().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

type BudgetMatchOptions = {
  readonly url?: string | undefined;
  readonly retryAfter?: string | undefined;
};

function parseBudgetPeriod(
  value: string | undefined,
): GatewayBudgetPeriod | undefined {
  return value === "daily" || value === "weekly" || value === "monthly"
    ? value
    : undefined;
}

function parseBatchScope(value: string | undefined): GatewayBudgetScope {
  return value === "virtual_key" || value === "provider" || value === "global"
    ? value
    : "unknown";
}

function policyScope(
  groups: Record<string, string | undefined>,
): GatewayBudgetScope {
  if (groups["key"] !== undefined) return "virtual_key";
  if (groups["provider"] !== undefined) return "provider";
  return "global";
}

function matchStructuredDetail(
  candidate: string,
  options: BudgetMatchOptions,
): GatewayBudgetExceededError | undefined {
  const policyMatch = POLICY_BUDGET.exec(candidate);
  if (policyMatch !== null) {
    const groups = policyMatch.groups ?? {};
    return new GatewayBudgetExceededError({
      scope: policyScope(groups),
      period: parseBudgetPeriod(groups["period"]),
      owner: groups["owner"],
      detail: policyMatch[0],
      url: options.url,
      retryAfter: options.retryAfter,
    });
  }
  const batchMatch = BATCH_BUDGET.exec(candidate);
  if (batchMatch !== null) {
    return new GatewayBudgetExceededError({
      scope: parseBatchScope(batchMatch.groups?.["scope"]),
      detail: batchMatch[0],
      url: options.url,
      retryAfter: options.retryAfter,
    });
  }
  return undefined;
}

function parseEnvelope(text: string): {
  readonly parsedJson: boolean;
  readonly code?: string | undefined;
  readonly message?: string | undefined;
} {
  try {
    const raw: unknown = JSON.parse(text);
    const parsed = GatewayErrorEnvelopeSchema.safeParse(raw).data?.error;
    const code =
      typeof parsed?.code === "string"
        ? parsed.code.trim().toLowerCase()
        : undefined;
    return { parsedJson: true, code, message: parsed?.message };
  } catch {
    return { parsedJson: false };
  }
}

/** Find a gateway `budget_exceeded` refusal in a response body or error message. */
export function gatewayBudgetExceededIn(
  text: string,
  options: BudgetMatchOptions = {},
): GatewayBudgetExceededError | undefined {
  const envelope = parseEnvelope(text);
  const candidate = envelope.message ?? text;
  const structured = matchStructuredDetail(candidate, options);
  if (structured !== undefined) return structured;
  const unknownBudget = () =>
    new GatewayBudgetExceededError({
      scope: "unknown",
      detail: "budget_exceeded",
      url: options.url,
      retryAfter: options.retryAfter,
    });
  if (envelope.code === "budget_exceeded") return unknownBudget();
  if (envelope.parsedJson) {
    return envelope.code === undefined &&
      envelope.message !== undefined &&
      BUDGET_PREFIX_PATTERN.test(envelope.message.trim())
      ? unknownBudget()
      : undefined;
  }
  return BUDGET_CODE_PATTERN.test(text) || BUDGET_PREFIX_PATTERN.test(text)
    ? unknownBudget()
    : undefined;
}

function collectErrorGraph(root: unknown): Error[] {
  const seen = new Set<unknown>();
  const collected: Error[] = [];
  const queue: unknown[] = [root];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!(current instanceof Error) || seen.has(current)) continue;
    seen.add(current);
    collected.push(current);
    if (current.cause !== undefined) queue.push(current.cause);
    if (RetryError.isInstance(current)) {
      for (const nested of current.errors) queue.push(nested);
    }
  }
  return collected;
}

/** Find a gateway `budget_exceeded` refusal in an error or any of its causes. */
export function gatewayBudgetExceededFrom(
  error: unknown,
): GatewayBudgetExceededError | undefined {
  const chain = collectErrorGraph(error);
  for (const item of chain) {
    if (item instanceof GatewayBudgetExceededError) return item;
  }
  for (const item of chain) {
    if (
      APICallError.isInstance(item) &&
      typeof item.responseBody === "string"
    ) {
      const fromBody = gatewayBudgetExceededIn(item.responseBody, {
        url: item.url,
        retryAfter: item.responseHeaders?.["retry-after"],
      });
      if (fromBody !== undefined) return fromBody;
    }
    const fromMessage = gatewayBudgetExceededIn(item.message);
    if (fromMessage !== undefined) return fromMessage;
  }
  return undefined;
}

/**
 * Turn the gateway's HTTP 429 `budget_exceeded` refusal into a non-retryable
 * {@link GatewayBudgetExceededError}. Ordinary transient 429 rate limits retain
 * their original response body and headers untouched.
 */
export function rejectGatewayBudgetExceeded(
  fetcher: RuntimeFetch,
): RuntimeFetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status !== 429) return response;
    const url = input instanceof Request ? input.url : input.toString();
    const budget = gatewayBudgetExceededIn(await response.clone().text(), {
      url,
      retryAfter: response.headers.get("retry-after") ?? undefined,
    });
    if (budget !== undefined) throw budget;
    return response;
  };
}
