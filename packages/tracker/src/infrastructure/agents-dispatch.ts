import {
  AgentsRegistryError,
  DEFAULT_TRPC_PATH,
  executeTrpcCall,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import { z } from "zod";
import {
  CancelDispatchInputSchema,
  CancelDispatchResultSchema,
  DeliverGuidanceRequestSchema,
  DeliverGuidanceResponseSchema,
  DispatchStatusSchema,
  EnqueueDispatchInputSchema,
  EnqueueDispatchResultSchema,
  ForIssueDispatchInputSchema,
  ForIssueDispatchResponseSchema,
  ForIssuesDispatchInputSchema,
  ForIssuesDispatchResponseSchema,
  TakeOverDispatchInputSchema,
  TakeOverDispatchResponseSchema,
  type CancelDispatchInput,
  type CancelDispatchResult,
  type DeliverGuidanceRequest,
  type DeliverGuidanceResponse,
  type DispatchStatus,
  type EnqueueDispatchInput,
  type EnqueueDispatchResult,
  type ForIssueDispatchResponse,
  type ForIssuesDispatchResponse,
  type TakeOverDispatchInput,
  type TakeOverDispatchResponse,
} from "@shepherdjerred/agent-identity/dispatch-contract";

const DEFAULT_DISPATCH_TIMEOUT_MS = 8000;

export type DispatchClientErrorCode =
  | "PRECONDITION_FAILED"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "TIMEOUT"
  | "BAD_GATEWAY";

export class DispatchClientError extends Error {
  constructor(
    readonly code: DispatchClientErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = "DispatchClientError";
  }
}

export type TrackerDispatchClient = {
  readonly enabled: boolean;
  status: () => Promise<DispatchStatus>;
  forIssue: (issueIdentifier: string) => Promise<ForIssueDispatchResponse>;
  forIssues: (
    issueIdentifiers: readonly string[],
  ) => Promise<ForIssuesDispatchResponse>;
  enqueue: (input: EnqueueDispatchInput) => Promise<EnqueueDispatchResult>;
  cancel: (input: CancelDispatchInput) => Promise<CancelDispatchResult>;
  deliverGuidance: (
    input: DeliverGuidanceRequest,
  ) => Promise<DeliverGuidanceResponse>;
  takeOver: (input: TakeOverDispatchInput) => Promise<TakeOverDispatchResponse>;
};

export type TrackerDispatchClientOptions = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly trpcPath?: string | undefined;
  readonly timeoutMs?: number | null | undefined;
  readonly fetch?: FetchLike | undefined;
};

const DISABLED_STATUS: DispatchStatus = {
  enabled: false,
  autoIntakeEnabled: false,
  providers: [],
  workers: [],
  activeAssignments: [],
  recentAssignments: [],
};

const NOT_CONFIGURED_MESSAGE =
  "Agent dispatch is not configured (AGENTS_API_URL is unset)";

export const NOOP_TRACKER_DISPATCH_CLIENT: TrackerDispatchClient = {
  enabled: false,
  status: () => Promise.resolve(DISABLED_STATUS),
  forIssue: () => Promise.resolve({ assignment: null, history: [] }),
  forIssues: () => Promise.resolve({ byIssue: {} }),
  enqueue: () =>
    Promise.reject(
      new DispatchClientError("PRECONDITION_FAILED", NOT_CONFIGURED_MESSAGE),
    ),
  cancel: () =>
    Promise.reject(
      new DispatchClientError("PRECONDITION_FAILED", NOT_CONFIGURED_MESSAGE),
    ),
  deliverGuidance: () =>
    Promise.resolve({
      delivered: false,
      assignmentId: null,
      status: null,
      error: NOT_CONFIGURED_MESSAGE,
    }),
  takeOver: () =>
    Promise.reject(
      new DispatchClientError("PRECONDITION_FAILED", NOT_CONFIGURED_MESSAGE),
    ),
};

function trimNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeTrpcPath(rawPath: string | undefined): string {
  const value = rawPath ?? DEFAULT_TRPC_PATH;
  const trimmed = value.replaceAll(/^\/+|\/+$/gu, "");
  return trimmed === "" ? "" : `/${trimmed}`;
}

const KnownTrpcCodeSchema = z.enum([
  "PRECONDITION_FAILED",
  "BAD_REQUEST",
  "NOT_FOUND",
  "CONFLICT",
  "UNAUTHORIZED",
  "FORBIDDEN",
]);

function mapRegistryError(error: unknown): DispatchClientError {
  if (error instanceof DispatchClientError) return error;
  if (error instanceof AgentsRegistryError) {
    if (error.code === "timeout") {
      return new DispatchClientError("TIMEOUT", error.message, {
        cause: error,
      });
    }
    if (error.code === "invalid_input") {
      return new DispatchClientError("BAD_REQUEST", error.message, {
        cause: error,
      });
    }
    if (error.code === "trpc") {
      const parsedCode = KnownTrpcCodeSchema.safeParse(error.trpcCode);
      if (parsedCode.success) {
        return new DispatchClientError(parsedCode.data, error.message, {
          cause: error,
        });
      }
    }
    return new DispatchClientError("BAD_GATEWAY", error.message, {
      cause: error,
    });
  }
  return new DispatchClientError(
    "BAD_GATEWAY",
    error instanceof Error ? error.message : String(error),
    { cause: error },
  );
}

/**
 * Creates a typed HTTP client for `packages/agents` `dispatch.*` tRPC
 * procedures. Returns `NOOP_TRACKER_DISPATCH_CLIENT` when `baseUrl` is unset.
 */
export function createTrackerDispatchClient(
  options: TrackerDispatchClientOptions = {},
): TrackerDispatchClient {
  const rawBaseUrl = trimNonEmpty(options.baseUrl);
  if (rawBaseUrl === undefined) return NOOP_TRACKER_DISPATCH_CLIENT;
  const parsed = new URL(rawBaseUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `TrackerDispatchClient baseUrl must use http or https: ${rawBaseUrl}`,
    );
  }
  const baseUrl = parsed.toString().replace(/\/+$/u, "");
  const trpcPath = normalizeTrpcPath(options.trpcPath);
  const token = trimNonEmpty(options.token);
  const timeoutMs =
    options.timeoutMs === undefined
      ? DEFAULT_DISPATCH_TIMEOUT_MS
      : options.timeoutMs;
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function call<TInput, TOutput>(params: {
    readonly procedure: string;
    readonly method: "GET" | "POST";
    readonly inputSchema: z.ZodType<TInput>;
    readonly outputSchema: z.ZodType<TOutput>;
    readonly rawInput: unknown;
  }): Promise<TOutput> {
    try {
      return await executeTrpcCall({
        doFetch,
        baseProcedureUrl: `${baseUrl}${trpcPath}/${params.procedure}`,
        method: params.method,
        procedure: params.procedure,
        token,
        timeoutMs,
        signal: undefined,
        identity: undefined,
        inputSchema: params.inputSchema,
        outputSchema: params.outputSchema,
        rawInput: params.rawInput,
      });
    } catch (error) {
      throw mapRegistryError(error);
    }
  }

  return {
    enabled: true,
    status: () =>
      call({
        procedure: "dispatch.status",
        method: "GET",
        inputSchema: z.undefined(),
        outputSchema: DispatchStatusSchema,
        rawInput: undefined,
      }),
    forIssue: (issueIdentifier) =>
      call({
        procedure: "dispatch.forIssue",
        method: "GET",
        inputSchema: ForIssueDispatchInputSchema,
        outputSchema: ForIssueDispatchResponseSchema,
        rawInput: { issueIdentifier },
      }),
    forIssues: (issueIdentifiers) =>
      issueIdentifiers.length === 0
        ? Promise.resolve({ byIssue: {} })
        : call({
            procedure: "dispatch.forIssues",
            method: "GET",
            inputSchema: ForIssuesDispatchInputSchema,
            outputSchema: ForIssuesDispatchResponseSchema,
            rawInput: { issueIdentifiers: [...issueIdentifiers] },
          }),
    enqueue: (input) =>
      call({
        procedure: "dispatch.enqueue",
        method: "POST",
        inputSchema: EnqueueDispatchInputSchema,
        outputSchema: EnqueueDispatchResultSchema,
        rawInput: input,
      }),
    cancel: (input) =>
      call({
        procedure: "dispatch.cancel",
        method: "POST",
        inputSchema: CancelDispatchInputSchema,
        outputSchema: CancelDispatchResultSchema,
        rawInput: input,
      }),
    deliverGuidance: (input) =>
      call({
        procedure: "dispatch.deliverGuidance",
        method: "POST",
        inputSchema: DeliverGuidanceRequestSchema,
        outputSchema: DeliverGuidanceResponseSchema,
        rawInput: input,
      }),
    takeOver: (input) =>
      call({
        procedure: "dispatch.takeOver",
        method: "POST",
        inputSchema: TakeOverDispatchInputSchema,
        outputSchema: TakeOverDispatchResponseSchema,
        rawInput: input,
      }),
  };
}

export function createTrackerDispatchClientFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  overrides: Pick<TrackerDispatchClientOptions, "fetch" | "timeoutMs"> = {},
): TrackerDispatchClient {
  return createTrackerDispatchClient({
    baseUrl: env["AGENTS_API_URL"],
    token: env["AGENTS_SERVICE_TOKEN"],
    ...overrides,
  });
}
