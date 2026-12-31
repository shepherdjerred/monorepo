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
type ModerationOptions = {
  credentials: ProviderCredentials;
  fetcher?: ModerationFetch;
};
type ImageContentType = "image/png" | "image/jpeg" | "image/webp";
type ModerationContent =
  | { kind: "text"; text: string }
  | { kind: "image"; bytes: Uint8Array; contentType: ImageContentType };
type ModerationInput =
  | string
  | [{ type: "image_url"; image_url: { url: string } }];

const ContentResponseSchema = z.object({
  model: z.string().min(1),
  results: z.tuple([
    z.object({
      flagged: z.boolean(),
      categories: z.record(z.string(), z.boolean()),
    }),
  ]),
});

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
function createModerationRequest<Output>(
  options: ModerationOptions,
  {
    timeoutMs,
    schema,
    invalidResponse,
    privateContent = false,
  }: {
    timeoutMs: number;
    schema: z.ZodType<Output>;
    invalidResponse: string;
    privateContent?: boolean;
  },
) {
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
  return async (input: ModerationInput): Promise<Output> => {
    let response: Response;
    try {
      response = await fetcher(endpointUrl, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          ...(privateContent
            ? { "x-llm-private-content": "support-moderation" }
            : {}),
          ...attribution,
        },
        body: JSON.stringify({ model: MODERATION_MODEL, input }),
        signal: AbortSignal.timeout(timeoutMs),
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
    const result = schema.safeParse(raw);
    if (!result.success) throw new TextModerationError(invalidResponse);
    return result.data;
  };
}

export function createTextModeration(options: ModerationOptions) {
  const moderate = createModerationRequest(options, {
    timeoutMs: 2500,
    schema: ResponseSchema,
    invalidResponse: "Moderation returned invalid scores",
  });
  return async (text: string) => {
    const result = await moderate(text);
    const scores = result.results[0]?.category_scores;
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
    return { model: result.model, scores };
  };
}

/** Classify a single item without publishing an image URL or logging its bytes. */
export function createContentModeration(options: ModerationOptions) {
  const moderate = createModerationRequest(options, {
    timeoutMs: 20_000,
    schema: ContentResponseSchema,
    invalidResponse: "Moderation returned an invalid verdict",
    privateContent: true,
  });
  return async (content: ModerationContent) => {
    const input: ModerationInput =
      content.kind === "text"
        ? content.text
        : [
            {
              type: "image_url",
              image_url: {
                url: `data:${content.contentType};base64,${Buffer.from(content.bytes).toString("base64")}`,
              },
            },
          ];
    const result = await moderate(input);
    const [{ flagged, categories }] = result.results;
    return {
      model: result.model,
      flagged,
      categories: Object.keys(categories).filter(
        (category) => categories[category] === true,
      ),
    };
  };
}
