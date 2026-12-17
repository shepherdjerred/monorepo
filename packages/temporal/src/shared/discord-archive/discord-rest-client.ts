import { z } from "zod/v4";
import {
  DiscordApiMessageSchema,
  type DiscordApiMessage,
} from "#shared/discord-archive/discord-api-schemas.ts";
import type { DiscordRateLimitCoordinator } from "./discord-rate-limit.ts";

const API_BASE_URL = "https://discord.com/api/v10";
const MAX_RETRIES = 8;
const MESSAGE_CONTENT_FLAGS = (1n << 18n) | (1n << 19n);
// GATEWAY_GUILD_MEMBERS (bit 14) and GATEWAY_GUILD_MEMBERS_LIMITED (bit 15):
// the Server Members privileged intent, required by GET /guilds/{id}/members.
const GUILD_MEMBERS_FLAGS = (1n << 14n) | (1n << 15n);

const RateLimitResponseSchema = z.looseObject({
  retry_after: z.number().nonnegative(),
  global: z.boolean().optional(),
});

type RateLimitMetadata = {
  limit: number | null;
  remaining: number | null;
  resetAfterSeconds: number | null;
  bucket: string | null;
};

type CompletedDiscordRequest = {
  response: Response;
  requestedAt: string;
  completedAt: string;
  body: string;
  metadata: RateLimitMetadata;
  rateLimitRetryDelayMs: number | null;
};

class DiscordNetworkRequestError extends Error {
  public constructor(cause: unknown) {
    super("Discord network request failed", { cause });
  }
}

export type DiscordRestResponse<T> = {
  data: T;
  rawBody: string;
  requestedAt: string;
  completedAt: string;
  retryCount: number;
  rateLimit: RateLimitMetadata;
};

export type DiscordRestProgress = {
  phase:
    | "global-rate-limit-wait"
    | "network-retry-wait"
    | "rate-limit-wait"
    | "server-retry-wait"
    | "request";
  path: string;
  attempt: number;
  delayMs: number;
};

export type DiscordRestClientHooks = {
  cancellationSignal: AbortSignal;
  onProgress: (progress: DiscordRestProgress) => void;
  wait: (delayMs: number, progress: DiscordRestProgress) => Promise<void>;
};

export type DiscordRequestOutcome =
  | "success"
  | "rate-limited"
  | "retryable-server-error"
  | "retryable-network-error"
  | "fatal-network-error"
  | "fatal-error"
  | "auth-failure";

/** Request-outcome sink, injected so the client carries no metrics registry. */
export type DiscordRestClientMetrics = {
  recordRequest: (outcome: DiscordRequestOutcome) => void;
};

export type DiscordRestClientOptions = {
  token: string;
  /** Serialises requests per Discord application across workers. */
  rateLimitCoordinator: DiscordRateLimitCoordinator;
  metrics: DiscordRestClientMetrics;
  hooks?: DiscordRestClientHooks;
};

function parseNullableIntegerHeader(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseNullableNumberHeader(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function rateLimitMetadata(headers: Headers): RateLimitMetadata {
  return {
    limit: parseNullableIntegerHeader(headers.get("x-ratelimit-limit")),
    remaining: parseNullableIntegerHeader(headers.get("x-ratelimit-remaining")),
    resetAfterSeconds: parseNullableNumberHeader(
      headers.get("x-ratelimit-reset-after"),
    ),
    bucket: headers.get("x-ratelimit-bucket"),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error: unknown) {
    throw new Error("Discord returned invalid JSON", { cause: error });
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function retryDelayMs(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** attempt);
}

/**
 * Verifies the bot's application identity and privileged intents. Message
 * Content is always required (without it Discord returns empty content). A
 * guild profile that captures structure also requires the Server Members
 * intent, otherwise the member list endpoint answers 403.
 */
export function requireMessageContentIntent(input: {
  applicationId: string;
  botUserId: string;
  flags?: number;
  flagsNew?: string;
  requireGuildMembers: boolean;
}): void {
  if (input.applicationId !== input.botUserId) {
    throw new Error(
      `Discord application ${input.applicationId} does not match bot user ${input.botUserId}`,
    );
  }
  const flags =
    input.flagsNew === undefined
      ? input.flags === undefined
        ? undefined
        : BigInt(input.flags)
      : BigInt(input.flagsNew);
  if (flags === undefined || (flags & MESSAGE_CONTENT_FLAGS) === 0n) {
    throw new Error(
      "Discord Message Content intent is not enabled; refusing to capture empty content fields",
    );
  }
  if (input.requireGuildMembers && (flags & GUILD_MEMBERS_FLAGS) === 0n) {
    throw new Error(
      "Discord Server Members intent (GATEWAY_GUILD_MEMBERS) is not enabled; refusing to capture guild structure without the member list",
    );
  }
}

export class DiscordRestClient {
  readonly #token: string;
  readonly #hooks: DiscordRestClientHooks | undefined;
  readonly #rateLimitCoordinator: DiscordRateLimitCoordinator;
  readonly #metrics: DiscordRestClientMetrics;

  public constructor(options: DiscordRestClientOptions) {
    if (options.token === "") {
      throw new Error("Discord archival bot token must not be empty");
    }
    this.#token = options.token;
    this.#hooks = options.hooks;
    this.#rateLimitCoordinator = options.rateLimitCoordinator;
    this.#metrics = options.metrics;
  }

  async #wait(delayMs: number, progress: DiscordRestProgress): Promise<void> {
    this.#hooks?.cancellationSignal.throwIfAborted();
    this.#hooks?.onProgress(progress);
    await (this.#hooks === undefined
      ? Bun.sleep(delayMs)
      : this.#hooks.wait(delayMs, progress));
    this.#hooks?.cancellationSignal.throwIfAborted();
  }

  async #waitForGlobalCeiling(
    path: string,
    attempt: number,
    holder: string,
  ): Promise<void> {
    for (;;) {
      const result = await this.#rateLimitCoordinator.tryAcquire({
        holder,
        nowMs: Date.now(),
      });
      if (result.acquired) {
        return;
      }
      await this.#wait(result.retryAfterMs, {
        phase: "global-rate-limit-wait",
        path,
        attempt,
        delayMs: result.retryAfterMs,
      });
    }
  }

  async #performLeasedRequest(
    path: string,
    holder: string,
  ): Promise<CompletedDiscordRequest> {
    let releaseNotBeforeMs: number | undefined;
    let releaseCompletedAtMs: number | undefined;
    let outcome: { request: CompletedDiscordRequest } | { error: unknown };
    try {
      const requestedAt = new Date().toISOString();
      let response: Response;
      let body: string;
      try {
        const timeoutSignal = AbortSignal.timeout(30_000);
        response = await fetch(`${API_BASE_URL}${path}`, {
          headers: { Authorization: `Bot ${this.#token}` },
          signal:
            this.#hooks === undefined
              ? timeoutSignal
              : AbortSignal.any([
                  this.#hooks.cancellationSignal,
                  timeoutSignal,
                ]),
        });
        body = await response.text();
      } catch (error: unknown) {
        throw new DiscordNetworkRequestError(error);
      }
      const completedAt = new Date().toISOString();
      const completedAtMs = Date.parse(completedAt);
      releaseCompletedAtMs = completedAtMs;
      const metadata = rateLimitMetadata(response.headers);
      if (metadata.remaining === 0 && metadata.resetAfterSeconds !== null) {
        releaseNotBeforeMs =
          completedAtMs + Math.ceil(metadata.resetAfterSeconds * 1000);
      }
      let rateLimitRetryDelayMs: number | null = null;
      if (response.status === 429) {
        const limited = RateLimitResponseSchema.parse(parseJson(body));
        rateLimitRetryDelayMs = Math.ceil(limited.retry_after * 1000);
        releaseNotBeforeMs = Math.max(
          releaseNotBeforeMs ?? 0,
          completedAtMs + rateLimitRetryDelayMs,
        );
      }
      outcome = {
        request: {
          response,
          requestedAt,
          completedAt,
          body,
          metadata,
          rateLimitRetryDelayMs,
        },
      };
    } catch (error: unknown) {
      outcome = { error };
    }
    const released = await this.#rateLimitCoordinator.release({
      holder,
      completedAtMs: releaseCompletedAtMs ?? Date.now(),
      ...(releaseNotBeforeMs === undefined
        ? {}
        : { notBeforeMs: releaseNotBeforeMs }),
    });
    if (!released) {
      throw new Error(`lost Discord request lease before release for ${path}`);
    }
    if ("error" in outcome) {
      throw outcome.error;
    }
    return outcome.request;
  }

  async #handleNetworkError(
    error: unknown,
    path: string,
    attempt: number,
  ): Promise<void> {
    this.#hooks?.cancellationSignal.throwIfAborted();
    if (!(error instanceof DiscordNetworkRequestError)) {
      throw error;
    }
    if (attempt === MAX_RETRIES) {
      this.#metrics.recordRequest("fatal-network-error");
      throw new Error(
        `Discord request failed after ${String(attempt + 1)} attempts: ${path}`,
        { cause: error },
      );
    }
    this.#metrics.recordRequest("retryable-network-error");
    const delayMs = retryDelayMs(attempt);
    await this.#wait(delayMs, {
      phase: "network-retry-wait",
      path,
      attempt,
      delayMs,
    });
  }

  async #waitForRetryableResponse(
    request: CompletedDiscordRequest,
    path: string,
    attempt: number,
  ): Promise<void> {
    if (request.response.status === 429) {
      this.#metrics.recordRequest("rate-limited");
      const retryDelay = request.rateLimitRetryDelayMs;
      if (retryDelay === null) {
        throw new Error("Discord 429 response lacks a retry delay");
      }
      await this.#wait(retryDelay, {
        phase: "rate-limit-wait",
        path,
        attempt,
        delayMs: retryDelay,
      });
      return;
    }
    this.#metrics.recordRequest("retryable-server-error");
    const delayMs = retryDelayMs(attempt);
    await this.#wait(delayMs, {
      phase: "server-retry-wait",
      path,
      attempt,
      delayMs,
    });
  }

  async get<T>(
    path: string,
    schema: z.ZodType<T>,
  ): Promise<DiscordRestResponse<T>> {
    if (!path.startsWith("/")) {
      throw new Error(`Discord REST path must start with "/": ${path}`);
    }

    let attempt = 0;
    const rateLimitHolder = crypto.randomUUID();
    while (attempt <= MAX_RETRIES) {
      await this.#waitForGlobalCeiling(path, attempt, rateLimitHolder);
      this.#hooks?.onProgress({
        phase: "request",
        path,
        attempt,
        delayMs: 0,
      });
      let request: CompletedDiscordRequest;
      try {
        request = await this.#performLeasedRequest(path, rateLimitHolder);
      } catch (error: unknown) {
        await this.#handleNetworkError(error, path, attempt);
        attempt += 1;
        continue;
      }

      if (request.response.status === 401 || request.response.status === 403) {
        this.#metrics.recordRequest("auth-failure");
        throw new Error(
          `Discord authorization failed with ${String(request.response.status)} for ${path}; refusing to continue because archive completeness cannot be proven`,
        );
      }
      if (request.response.ok) {
        this.#metrics.recordRequest("success");
        return {
          data: schema.parse(parseJson(request.body)),
          rawBody: request.body,
          requestedAt: request.requestedAt,
          completedAt: request.completedAt,
          retryCount: attempt,
          rateLimit: request.metadata,
        };
      }
      if (
        attempt === MAX_RETRIES ||
        !isRetryableStatus(request.response.status)
      ) {
        this.#metrics.recordRequest("fatal-error");
        throw new Error(
          `Discord request failed with ${String(request.response.status)} for ${path}: ${request.body.slice(0, 500)}`,
        );
      }

      await this.#waitForRetryableResponse(request, path, attempt);
      attempt += 1;
    }

    throw new Error(`Discord retry loop exhausted unexpectedly for ${path}`);
  }

  async getMessages(input: {
    channelId: string;
    before?: string;
    after?: string;
  }): Promise<DiscordRestResponse<DiscordApiMessage[]>> {
    if (input.before !== undefined && input.after !== undefined) {
      throw new Error("Discord messages request cannot set before and after");
    }
    const query = new URLSearchParams({ limit: "100" });
    if (input.before !== undefined) {
      query.set("before", input.before);
    }
    if (input.after !== undefined) {
      query.set("after", input.after);
    }
    return await this.get(
      `/channels/${input.channelId}/messages?${query.toString()}`,
      z.array(DiscordApiMessageSchema),
    );
  }
}
