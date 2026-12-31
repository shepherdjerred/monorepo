import type { z } from "zod";
import type { FetchLike } from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import { ConnectorRateLimitError } from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson, parseRetryAfterSeconds } from "./http.ts";
import { ADAPTER_KEY } from "./snaptrade-normalize.ts";

const DEFAULT_BASE_URL = "https://api.snaptrade.com/api/v1";
/** SnapTrade's rate limit windows are one minute; a longer wait is a new sync. */
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;

/** SnapTrade documents these as seconds until the exhausted window resets. */
function rateLimitWaitSeconds(headers: Headers): number | undefined {
  const waits = [parseRetryAfterSeconds(headers.get("retry-after"))];
  for (const scope of ["x-ratelimit", "x-ratelimit-account"]) {
    if (headers.get(`${scope}-remaining`) === "0") {
      waits.push(parseRetryAfterSeconds(headers.get(`${scope}-reset`)));
    }
  }
  const known = waits.filter((wait) => wait !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

type SnapTradeClientConfig = {
  readonly clientId: string;
  readonly consumerKey: string;
  /** Commercial keys only. A Personal key is its own user: omit both. */
  readonly userId?: string | undefined;
  readonly userSecret?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly sleep?: ((milliseconds: number) => Promise<void>) | undefined;
};

export class SnapTradeClient {
  private readonly clientId: string;
  private readonly consumerKey: string;
  private readonly userParams: Readonly<Record<string, string>>;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(config: SnapTradeClientConfig) {
    // An unset 1Password field reaches the process as an empty string.
    const userId = config.userId ?? "";
    const userSecret = config.userSecret ?? "";
    if ((userId === "") !== (userSecret === "")) {
      throw new TypeError(
        "SnapTrade userId and userSecret must be set together, or both omitted for a Personal key",
      );
    }
    this.clientId = config.clientId;
    this.consumerKey = config.consumerKey;
    this.userParams = userId === "" ? {} : { userId, userSecret };
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleep = config.sleep ?? ((milliseconds) => Bun.sleep(milliseconds));
  }

  /** The signature covers the request path and query exactly as sent. */
  private buildSignedRequest(
    endpoint: string,
    params: Readonly<Record<string, string>>,
  ): { readonly url: string; readonly init: RequestInit } {
    const url = new URL(`${this.baseUrl}${endpoint}`);
    url.search = new URLSearchParams({
      clientId: this.clientId,
      timestamp: String(Math.floor(Date.now() / 1000)),
      ...this.userParams,
      ...params,
    }).toString();
    const signature = new Bun.CryptoHasher("sha256", this.consumerKey)
      .update(
        JSON.stringify({
          content: null,
          path: url.pathname,
          query: url.search.slice(1),
        }),
      )
      .digest("base64");
    return {
      url: url.toString(),
      init: {
        method: "GET",
        headers: { Accept: "application/json", Signature: signature },
      },
    };
  }

  /** Waits out one rate limit window, then re-signs and retries once. */
  async get<T>(
    endpoint: string,
    schema: z.ZodType<T>,
    params: Readonly<Record<string, string>> = {},
  ): Promise<T> {
    let waitSeconds: number | undefined;
    const attempt = (): Promise<T> =>
      fetchAndParseJson({
        ...this.buildSignedRequest(endpoint, params),
        fetchImpl: async (input, init) => {
          const response = await this.fetchImpl(input, init);
          waitSeconds = rateLimitWaitSeconds(response.headers);
          return response;
        },
        schema,
        adapterKey: ADAPTER_KEY,
        endpoint,
      });
    try {
      return await attempt();
    } catch (error: unknown) {
      if (
        waitSeconds === undefined ||
        !(error instanceof ConnectorRateLimitError) ||
        waitSeconds > MAX_RATE_LIMIT_WAIT_SECONDS
      ) {
        throw error;
      }
      await this.sleep(waitSeconds * 1000);
      return attempt();
    }
  }
}
