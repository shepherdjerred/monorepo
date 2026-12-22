export const OPENAI_BUDGET_CODES = [
  "api_key_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "credit_balance_exhausted",
  "insufficient_quota",
] as const;

export type OpenAiBudgetCode = (typeof OPENAI_BUDGET_CODES)[number];

export class ProviderBudgetExceeded extends Error {
  constructor(
    readonly code: OpenAiBudgetCode,
    readonly retryAt: string | null = null,
  ) {
    super(`OpenAI budget unavailable (${code})`);
    this.name = "ProviderBudgetExceeded";
  }
}

export function providerRetryAt(header: string | null | undefined) {
  const value = header?.trim() ?? "";
  const seconds = value === "" ? Number.NaN : Number(value);
  const deadline =
    Number.isFinite(seconds) && seconds >= 0
      ? Date.now() + seconds * 1000
      : Date.parse(header ?? "");
  const retryDate = new Date(deadline);
  return retryDate.getUTCFullYear() <= 9999 ? retryDate.toISOString() : null;
}

function codeIn(value: unknown): OpenAiBudgetCode | undefined {
  return typeof value === "string"
    ? OPENAI_BUDGET_CODES.find((code) => value.toLowerCase().includes(code))
    : undefined;
}

function budgetCodeInMessage(value: unknown): OpenAiBudgetCode | undefined {
  if (typeof value !== "string") return undefined;
  const direct = codeIn(value);
  if (direct !== undefined) return direct;
  if (
    /\bproject has reached its (?:configured enforced )?spend limit\b/iu.test(
      value,
    )
  )
    return "project_spend_limit_exceeded";
  if (/\bexceeded your current quota\b/iu.test(value))
    return "insufficient_quota";
  return undefined;
}

/** The native SDK may omit the JSON envelope and include only its error text. */
export function providerBudgetFailure(
  error: unknown,
): ProviderBudgetExceeded | undefined {
  const seen = new Set<Error>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    if (cause instanceof ProviderBudgetExceeded) return cause;
    seen.add(cause);
    const code = budgetCodeInMessage(cause.message);
    if (code !== undefined) return new ProviderBudgetExceeded(code);
    cause = cause.cause;
  }
  return undefined;
}

function parseGatewayOrigin(rawUrl: string | undefined): string | undefined {
  const trimmed = rawUrl?.trim();
  if (trimmed === undefined || trimmed === "") return undefined;
  try {
    return new URL(trimmed).origin;
  } catch {
    return undefined;
  }
}

function isOpenAiBudgetEndpoint(
  url: URL,
  gatewayOrigin: string | undefined,
): boolean {
  if (url.hostname === "api.openai.com") return true;
  if (!/(?:^|\/)openai\/v1(?:\/|$)/u.test(url.pathname)) return false;
  return gatewayOrigin === undefined || url.origin === gatewayOrigin;
}

type BudgetFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

function extractOpenAiBudgetCode(data: unknown): OpenAiBudgetCode | undefined {
  if (typeof data !== "object" || data === null || !("error" in data))
    return undefined;
  const body = data.error;
  if (typeof body !== "object" || body === null) return undefined;
  return (
    codeIn("code" in body ? body.code : undefined) ??
    codeIn("type" in body ? body.type : undefined) ??
    budgetCodeInMessage("message" in body ? body.message : undefined)
  );
}

/** Keep provider limits out of the AI SDK's ordinary HTTP 429 retry path. */
export function rejectOpenAiBudgetResponses(
  fetcher: BudgetFetch,
  options: { readonly gatewayUrl?: string | undefined } = {},
): BudgetFetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status !== 429) return response;
    const url = new URL(input instanceof Request ? input.url : input);
    const configuredGatewayUrl =
      "gatewayUrl" in options ? options.gatewayUrl : Bun.env["LLM_GATEWAY_URL"];
    if (!isOpenAiBudgetEndpoint(url, parseGatewayOrigin(configuredGatewayUrl)))
      return response;
    const data: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    const code = extractOpenAiBudgetCode(data);
    if (code !== undefined)
      throw new ProviderBudgetExceeded(
        code,
        providerRetryAt(response.headers.get("retry-after")),
      );
    return response;
  };
}
