export const OPENAI_BUDGET_CODES = [
  "api_key_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "credit_balance_exhausted",
  "insufficient_quota",
] as const;

type OpenAiBudgetCode = (typeof OPENAI_BUDGET_CODES)[number];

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

/** The native SDK may omit the JSON envelope and include only its error text. */
export function providerBudgetFailure(
  error: unknown,
): ProviderBudgetExceeded | undefined {
  const seen = new Set<Error>();
  let cause = error;
  while (cause instanceof Error && !seen.has(cause)) {
    if (cause instanceof ProviderBudgetExceeded) return cause;
    seen.add(cause);
    const code = codeIn(cause.message);
    if (code !== undefined) return new ProviderBudgetExceeded(code);
    if (
      /\bproject has reached its (?:configured enforced )?spend limit\b/iu.test(
        cause.message,
      )
    )
      return new ProviderBudgetExceeded("project_spend_limit_exceeded");
    if (/\bexceeded your current quota\b/iu.test(cause.message))
      return new ProviderBudgetExceeded("insufficient_quota");
    cause = cause.cause;
  }
  return undefined;
}

type BudgetFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

/** Keep provider limits out of the AI SDK's ordinary HTTP 429 retry path. */
export function rejectOpenAiBudgetResponses(fetcher: BudgetFetch): BudgetFetch {
  return async (input, init) => {
    const response = await fetcher(input, init);
    if (response.status !== 429) return response;
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "api.openai.com") return response;
    const data: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    if (typeof data !== "object" || data === null || !("error" in data))
      return response;
    const body = data.error;
    if (typeof body !== "object" || body === null) return response;
    const code =
      codeIn("code" in body ? body.code : undefined) ??
      codeIn("type" in body ? body.type : undefined);
    if (code !== undefined)
      throw new ProviderBudgetExceeded(
        code,
        providerRetryAt(response.headers.get("retry-after")),
      );
    return response;
  };
}
