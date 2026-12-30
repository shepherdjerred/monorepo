import { z } from "zod";
import { gatewayBudgetExceededIn, gatewayDenialIn } from "./gateway-denial.ts";
import { gatewayAttributionHeaders, resolveGatewayOrThrow } from "./gateway.ts";
import type { ProviderCredentials } from "./types.ts";

const MODERATION_MODEL = "omni-moderation-latest";

const ScoresSchema = z.record(z.string(), z.number().min(0).max(1));
const ResponseSchema = z.object({
  model: z.string().min(1),
  results: z.array(z.object({ category_scores: ScoresSchema })).length(1),
});

type ModerationFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Safe diagnostics only: callers may report the message without private provider bodies. */
export class TextModerationError extends Error {
  readonly status?: number | undefined;
  readonly budgetExceeded: boolean;

  constructor(
    message: string,
    options?: {
      readonly status?: number | undefined;
      readonly budgetExceeded?: boolean;
      readonly cause?: unknown;
    },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "TextModerationError";
    this.status = options?.status;
    this.budgetExceeded = options?.budgetExceeded ?? false;
  }
}

async function throwModerationHttpError(
  response: Response,
  endpointUrl: string,
): Promise<never> {
  if (response.status === 403) {
    const denial = gatewayDenialIn(
      await response.text(),
      MODERATION_MODEL,
      endpointUrl,
    );
    throw new TextModerationError(
      denial?.message ?? "Moderation returned HTTP 403",
      { status: 403, cause: denial },
    );
  }
  if (response.status === 429) {
    const budget = gatewayBudgetExceededIn(await response.text(), {
      url: endpointUrl,
      retryAfter: response.headers.get("retry-after") ?? undefined,
    });
    throw new TextModerationError(
      budget?.message ?? "Moderation returned HTTP 429",
      { status: 429, budgetExceeded: budget !== undefined, cause: budget },
    );
  }
  throw new TextModerationError(
    `Moderation returned HTTP ${String(response.status)}`,
    { status: response.status },
  );
}

/** Dedicated free classifier transport. Never log input or provider response bodies. */
export function createTextModeration(options: {
  credentials: ProviderCredentials;
  fetcher?: ModerationFetch;
}) {
  const gateway = resolveGatewayOrThrow(
    options.credentials.gateway,
    (message) => new TextModerationError(message),
  );
  if (gateway === undefined) {
    throw new TextModerationError(
      "Moderation requires LLM gateway credentials (set LLM_GATEWAY_URL and LLM_GATEWAY_API_KEY)",
    );
  }
  const apiKey = gateway.apiKey;
  const endpointUrl = `${gateway.url}/openai/v1/moderations`;
  const attribution = gatewayAttributionHeaders(gateway);
  const fetcher = options.fetcher ?? fetch;
  return async (
    text: string,
  ): Promise<{
    model: string;
    scores: Record<string, number>;
  }> => {
    let response: Response;
    try {
      response = await fetcher(endpointUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          ...attribution,
        },
        body: JSON.stringify({ model: MODERATION_MODEL, input: text }),
        signal: AbortSignal.timeout(2500),
      });
    } catch {
      throw new TextModerationError("Moderation transport failed");
    }
    if (!response.ok) {
      await throwModerationHttpError(response, endpointUrl);
    }
    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw new TextModerationError("Moderation returned invalid JSON");
    }
    const result = ResponseSchema.safeParse(raw);
    if (!result.success)
      throw new TextModerationError("Moderation returned invalid scores");
    const scores = result.data.results[0]?.category_scores;
    if (scores === undefined)
      throw new TextModerationError("Moderation result missing");
    for (const category of [
      "hate",
      "hate/threatening",
      "harassment",
      "harassment/threatening",
    ])
      if (scores[category] === undefined)
        throw new TextModerationError("Moderation category missing");
    return { model: result.data.model, scores };
  };
}
