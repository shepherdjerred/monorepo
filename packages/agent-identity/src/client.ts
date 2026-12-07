import { z } from "zod";
import {
  AGENT_IDENTITY_HEADER,
  AgentWorktreeRemovedInputSchema,
  AgentWorktreeReportSchema,
  RegisterAgentInputSchema,
  UpsertAgentLinksInputSchema,
  encodeAgentIdentityHeader,
  type AgentEnvelopeInput,
  type AgentWorktreeRemovedInput,
  type AgentWorktreeReport,
  type RegisterAgentInput,
  type UpsertAgentLinksInput,
} from "./schema.ts";

export const DEFAULT_TRPC_PATH = "/trpc";
export const DEFAULT_TIMEOUT_MS = 5000;

/** Canonical tRPC procedure names exposed by `packages/agents`. */
export const AGENTS_REGISTRY_PROCEDURES = {
  registerAgent: "agents.register",
  upsertLinks: "agents.upsertLinks",
  reportWorktree: "worktrees.report",
  markWorktreeRemoved: "worktrees.markRemoved",
} as const;

export type AgentsRegistryProcedure =
  (typeof AGENTS_REGISTRY_PROCEDURES)[keyof typeof AGENTS_REGISTRY_PROCEDURES];

export type AgentsRegistryErrorCode =
  | "invalid_input"
  | "timeout"
  | "network"
  | "http"
  | "trpc"
  | "invalid_response";

export class AgentsRegistryError extends Error {
  readonly code: AgentsRegistryErrorCode;
  readonly procedure: string;
  readonly url: string;
  readonly status: number | undefined;
  readonly trpcCode: string | undefined;

  constructor(
    code: AgentsRegistryErrorCode,
    message: string,
    details: {
      readonly procedure: string;
      readonly url: string;
      readonly status?: number | undefined;
      readonly trpcCode?: string | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(message, { cause: details.cause });
    this.name = "AgentsRegistryError";
    this.code = code;
    this.procedure = details.procedure;
    this.url = details.url;
    this.status = details.status;
    this.trpcCode = details.trpcCode;
  }
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type AgentsRegistryClientOptions = {
  /** Base URL of `packages/agents` (e.g. `http://agents.agents.svc.cluster.local:3000`). */
  readonly baseUrl: string;
  /** Optional bearer token sent as `Authorization: Bearer <token>`. */
  readonly token?: string | undefined;
  /** tRPC mount prefix on `baseUrl`. Defaults to `"/trpc"`. */
  readonly trpcPath?: string | undefined;
  /** Default request timeout in milliseconds (`null` disables). Defaults to 5000. */
  readonly timeoutMs?: number | null | undefined;
  /** Custom `fetch` implementation for testing or alternative transports. */
  readonly fetch?: FetchLike | undefined;
  /**
   * When true, methods swallow failures, invoke `onError` if provided, and
   * resolve to `undefined` instead of throwing `AgentsRegistryError`.
   */
  readonly bestEffort?: boolean | undefined;
  /** Optional callback invoked when a `bestEffort` call fails. */
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

export type AgentsRegistryCallOptions = {
  /** Override per-call timeout in milliseconds (`null` disables). */
  readonly timeoutMs?: number | null | undefined;
  /** Optional caller-controlled abort signal. */
  readonly signal?: AbortSignal | undefined;
  /** Override the client's `bestEffort` setting for this call. */
  readonly bestEffort?: boolean | undefined;
  /** Optional caller identity attached via `x-agent-identity`. */
  readonly identity?: AgentEnvelopeInput | undefined;
};

export type OptionalAgentsRegistryClientOptions = {
  /** Logical service name logged on best-effort push failures. */
  readonly service?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

export type ExecuteTrpcCallParams<TInput, TOutput> = {
  readonly doFetch: FetchLike;
  readonly baseProcedureUrl: string;
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly token: string | undefined;
  readonly timeoutMs: number | null;
  readonly signal: AbortSignal | undefined;
  readonly identity: AgentEnvelopeInput | undefined;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly rawInput: unknown;
};

const TrpcErrorBodySchema = z.object({
  error: z.object({
    message: z.string().optional(),
    code: z.number().optional(),
    data: z
      .object({
        code: z.string().optional(),
        httpStatus: z.number().optional(),
      })
      .optional(),
  }),
});

const TrpcSuccessBodySchema = z.object({
  result: z.object({
    data: z.unknown(),
  }),
});

function trimNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeBaseUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `AgentsRegistryClient baseUrl must use http or https: ${rawUrl}`,
    );
  }
  return parsed.toString().replace(/\/+$/u, "");
}

function normalizeTrpcPath(rawPath: string | undefined): string {
  const value = rawPath ?? DEFAULT_TRPC_PATH;
  const trimmed = value.replaceAll(/^\/+|\/+$/gu, "");
  return trimmed === "" ? "" : `/${trimmed}`;
}

function isTimeoutError(
  error: unknown,
  callerSignal: AbortSignal | undefined,
): boolean {
  return (
    callerSignal?.aborted !== true &&
    (error instanceof DOMException || error instanceof Error) &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

function buildRequestSignal(
  timeoutMs: number | null,
  callerSignal: AbortSignal | undefined,
): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (callerSignal !== undefined) signals.push(callerSignal);
  if (timeoutMs !== null) signals.push(AbortSignal.timeout(timeoutMs));
  return signals.length === 0 ? undefined : AbortSignal.any(signals);
}

function buildTrpcHeaders(params: {
  readonly procedure: string;
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly token: string | undefined;
  readonly identity: AgentEnvelopeInput | undefined;
}): Headers {
  const headers = new Headers({ Accept: "application/json" });
  if (params.method === "POST") headers.set("Content-Type", "application/json");
  if (params.token !== undefined) {
    headers.set("Authorization", `Bearer ${params.token}`);
  }
  if (params.identity !== undefined) {
    try {
      headers.set(
        AGENT_IDENTITY_HEADER,
        encodeAgentIdentityHeader(params.identity),
      );
    } catch (error) {
      throw new AgentsRegistryError(
        "invalid_input",
        `Invalid identity header for ${params.procedure}`,
        { procedure: params.procedure, url: params.url, cause: error },
      );
    }
  }
  return headers;
}

function parseResponseJson(
  procedure: string,
  url: string,
  response: Response,
  bodyText: string,
): unknown {
  if (bodyText.trim().length === 0) return undefined;
  try {
    return JSON.parse(bodyText);
  } catch (error) {
    if (!response.ok) {
      throw new AgentsRegistryError(
        "http",
        `HTTP ${String(response.status)} calling ${procedure}`,
        { procedure, url, status: response.status, cause: error },
      );
    }
    throw new AgentsRegistryError(
      "invalid_response",
      `Invalid JSON response from ${procedure}`,
      { procedure, url, status: response.status, cause: error },
    );
  }
}

function unwrapTrpcResponse<TOutput>(params: {
  readonly procedure: string;
  readonly url: string;
  readonly response: Response;
  readonly parsedJson: unknown;
  readonly outputSchema: z.ZodType<TOutput>;
}): TOutput {
  const { procedure, url, response, parsedJson, outputSchema } = params;
  const trpcError = TrpcErrorBodySchema.safeParse(parsedJson);
  if (trpcError.success) {
    const message =
      trpcError.data.error.message ??
      `tRPC error calling ${procedure} (HTTP ${String(response.status)})`;
    throw new AgentsRegistryError("trpc", message, {
      procedure,
      url,
      status: trpcError.data.error.data?.httpStatus ?? response.status,
      trpcCode: trpcError.data.error.data?.code,
    });
  }

  if (!response.ok) {
    throw new AgentsRegistryError(
      "http",
      `HTTP ${String(response.status)} calling ${procedure}`,
      { procedure, url, status: response.status },
    );
  }

  const trpcSuccess = TrpcSuccessBodySchema.safeParse(parsedJson);
  const rawData = trpcSuccess.success
    ? trpcSuccess.data.result.data
    : parsedJson;
  const parsed = outputSchema.safeParse(rawData);
  if (!parsed.success) {
    throw new AgentsRegistryError(
      "invalid_response",
      `Invalid response payload from ${procedure}: ${parsed.error.message}`,
      { procedure, url, status: response.status, cause: parsed.error },
    );
  }
  return parsed.data;
}

/**
 * Executes a single typed HTTP tRPC query (`GET`) or mutation (`POST`) against
 * `packages/agents`, throwing `AgentsRegistryError` on validation, transport,
 * timeout, HTTP, or tRPC error responses.
 */
export async function executeTrpcCall<TInput, TOutput>(
  params: ExecuteTrpcCallParams<TInput, TOutput>,
): Promise<TOutput> {
  const parsedInput = params.inputSchema.safeParse(params.rawInput);
  if (!parsedInput.success) {
    throw new AgentsRegistryError(
      "invalid_input",
      `Invalid input for ${params.procedure}: ${parsedInput.error.message}`,
      {
        procedure: params.procedure,
        url: params.baseProcedureUrl,
        cause: parsedInput.error,
      },
    );
  }

  const url =
    params.method === "GET" && parsedInput.data !== undefined
      ? `${params.baseProcedureUrl}?input=${encodeURIComponent(JSON.stringify(parsedInput.data))}`
      : params.baseProcedureUrl;
  const headers = buildTrpcHeaders({
    procedure: params.procedure,
    url,
    method: params.method,
    token: params.token,
    identity: params.identity,
  });
  const signal = buildRequestSignal(params.timeoutMs, params.signal);

  let response: Response;
  try {
    response = await params.doFetch(url, {
      method: params.method,
      headers,
      ...(params.method === "POST"
        ? { body: JSON.stringify(parsedInput.data) }
        : {}),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    const timedOut = isTimeoutError(error, params.signal);
    throw new AgentsRegistryError(
      timedOut ? "timeout" : "network",
      timedOut
        ? `Request to ${params.procedure} timed out after ${String(params.timeoutMs)}ms`
        : `Network failure calling ${params.procedure}: ${error instanceof Error ? error.message : String(error)}`,
      { procedure: params.procedure, url, cause: error },
    );
  }

  const bodyText = await response.text();
  const parsedJson = parseResponseJson(
    params.procedure,
    url,
    response,
    bodyText,
  );
  return unwrapTrpcResponse({
    procedure: params.procedure,
    url,
    response,
    parsedJson,
    outputSchema: params.outputSchema,
  });
}

/**
 * Zero-dependency HTTP client for server-to-server push into `packages/agents`.
 * Supports both strict mode (throws `AgentsRegistryError`) and `bestEffort`
 * fire-and-forget mode (swallows failures and invokes optional `onError`).
 */
export class AgentsRegistryClient {
  readonly baseUrl: string;
  readonly trpcPath: string;
  private readonly token: string | undefined;
  private readonly defaultTimeoutMs: number | null;
  private readonly doFetch: FetchLike;
  private readonly defaultBestEffort: boolean;
  private readonly onError: ((error: AgentsRegistryError) => void) | undefined;

  constructor(options: AgentsRegistryClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.trpcPath = normalizeTrpcPath(options.trpcPath);
    this.token = trimNonEmpty(options.token);
    this.defaultTimeoutMs =
      options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
    this.doFetch =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.defaultBestEffort = options.bestEffort ?? false;
    this.onError = options.onError;
  }

  /** Register or refresh an agent envelope (and optional status/links). */
  async registerAgent(
    input: RegisterAgentInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<unknown> {
    return this.mutate(
      AGENTS_REGISTRY_PROCEDURES.registerAgent,
      RegisterAgentInputSchema,
      input,
      options,
    );
  }

  /** Upsert one or more typed links onto an existing agent key. */
  async upsertLinks(
    input: UpsertAgentLinksInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<unknown> {
    return this.mutate(
      AGENTS_REGISTRY_PROCEDURES.upsertLinks,
      UpsertAgentLinksInputSchema,
      input,
      options,
    );
  }

  /** Report a live git worktree snapshot observed on a machine. */
  async reportWorktree(
    input: AgentWorktreeReport,
    options?: AgentsRegistryCallOptions,
  ): Promise<unknown> {
    return this.mutate(
      AGENTS_REGISTRY_PROCEDURES.reportWorktree,
      AgentWorktreeReportSchema,
      input,
      options,
    );
  }

  /** Mark a previously reported git worktree as removed. */
  async markWorktreeRemoved(
    input: AgentWorktreeRemovedInput,
    options?: AgentsRegistryCallOptions,
  ): Promise<unknown> {
    return this.mutate(
      AGENTS_REGISTRY_PROCEDURES.markWorktreeRemoved,
      AgentWorktreeRemovedInputSchema,
      input,
      options,
    );
  }

  private procedureUrl(procedure: string): string {
    return `${this.baseUrl}${this.trpcPath}/${procedure}`;
  }

  private async mutate(
    procedure: AgentsRegistryProcedure,
    schema: z.ZodType,
    rawInput: unknown,
    options?: AgentsRegistryCallOptions,
  ): Promise<unknown> {
    const bestEffort = options?.bestEffort ?? this.defaultBestEffort;
    try {
      return await executeTrpcCall({
        doFetch: this.doFetch,
        baseProcedureUrl: this.procedureUrl(procedure),
        method: "POST",
        procedure,
        token: this.token,
        timeoutMs:
          options?.timeoutMs === undefined
            ? this.defaultTimeoutMs
            : options.timeoutMs,
        signal: options?.signal,
        identity: options?.identity,
        inputSchema: schema,
        outputSchema: z.unknown(),
        rawInput,
      });
    } catch (error) {
      const registryError =
        error instanceof AgentsRegistryError
          ? error
          : new AgentsRegistryError(
              "network",
              error instanceof Error ? error.message : String(error),
              {
                procedure,
                url: this.procedureUrl(procedure),
                cause: error,
              },
            );
      if (bestEffort) {
        try {
          this.onError?.(registryError);
        } catch {
          // Best-effort error hooks must never fail the caller.
        }
        return undefined;
      }
      throw registryError;
    }
  }
}

/**
 * Builds a best-effort `AgentsRegistryClient` when `baseUrl` is configured,
 * or returns `null` when unset/blank. Emits a structured warning on push
 * failures unless a custom `onError` callback is supplied.
 */
export function createOptionalAgentsRegistryClient(
  options: OptionalAgentsRegistryClientOptions = {},
): AgentsRegistryClient | null {
  const baseUrl = trimNonEmpty(options.baseUrl);
  if (baseUrl === undefined) return null;
  const service = options.service;
  return new AgentsRegistryClient({
    baseUrl,
    token: trimNonEmpty(options.token),
    bestEffort: true,
    fetch: options.fetch,
    onError:
      options.onError ??
      (service === undefined
        ? undefined
        : (error) => {
            console.warn(
              JSON.stringify({
                message: "agents_registry_push_failed",
                service,
                procedure: error.procedure,
                code: error.code,
                status: error.status,
                error: error.message,
              }),
            );
          }),
  });
}
