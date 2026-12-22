import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import type { FetchLike } from "./delivery-sync-http.ts";

const REQUEST_TIMEOUT_MS = 75_000;
const AUTH_ERROR_STATUSES = new Set([401, 403]);
const CONTRACT_ERROR_STATUSES = new Set([400, 404]);

const BootstrapSchema = z.object({
  AGENTS_API_URL: z.string().trim().pipe(z.url()),
  AGENTS_SCHEDULER_TOKEN: z.string().trim().min(1),
});

const TrpcEnvelopeSchema = z.object({
  result: z.object({
    data: z.unknown(),
  }),
});

const DispatchProviderSchema = z.enum([
  "claude-code",
  "codex",
  "antigravity",
  "grok",
  "muse",
]);

const DispatchedItemSchema = z.object({
  assignmentId: z.string(),
  issueIdentifier: z.string(),
  provider: DispatchProviderSchema,
  worker: z.string(),
});

export const AgentsDispatchTickSummarySchema = z.object({
  skipped: z.boolean(),
  reason: z.string().nullable(),
  dispatched: z.array(DispatchedItemSchema),
  reconciled: z.number().int().nonnegative(),
  errors: z.array(z.string()),
});

export type AgentsDispatchTickSummary = z.infer<
  typeof AgentsDispatchTickSummarySchema
>;

export type AgentsDispatchTickInput = {
  readonly maxDispatches?: number | undefined;
};

export type ExecuteAgentsDispatchTickOptions = {
  readonly agentsApiUrl: string;
  readonly agentsToken: string;
  readonly input?: AgentsDispatchTickInput | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly signal?: AbortSignal | undefined;
};

function buildRequestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal === undefined
    ? timeoutSignal
    : AbortSignal.any([signal, timeoutSignal]);
}

function classifyHttpFailure(status: number): Error {
  const message = `Agents API mutation dispatch.tick returned HTTP ${String(status)}`;
  if (AUTH_ERROR_STATUSES.has(status)) {
    return ApplicationFailure.nonRetryable(
      message,
      "AgentsDispatchAuthorizationError",
    );
  }
  if (CONTRACT_ERROR_STATUSES.has(status)) {
    return ApplicationFailure.nonRetryable(
      message,
      "AgentsDispatchContractError",
    );
  }
  return new Error(message);
}

/**
 * Calls `POST ${agentsApiUrl}/trpc/dispatch.tick` and validates the tRPC
 * response envelope and `DispatchTickResult` payload.
 */
export async function executeAgentsDispatchTick(
  options: ExecuteAgentsDispatchTickOptions,
): Promise<AgentsDispatchTickSummary> {
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const baseUrl = options.agentsApiUrl.replace(/\/+$/u, "");
  const endpoint = `${baseUrl}/trpc/dispatch.tick`;
  const body =
    options.input?.maxDispatches === undefined
      ? {}
      : { maxDispatches: options.input.maxDispatches };

  const response = await doFetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${options.agentsToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: buildRequestSignal(options.signal),
  });

  if (!response.ok) {
    throw classifyHttpFailure(response.status);
  }

  const envelope = TrpcEnvelopeSchema.safeParse(await response.json());
  if (!envelope.success) {
    throw ApplicationFailure.nonRetryable(
      `Invalid tRPC envelope from dispatch.tick: ${envelope.error.message}`,
      "AgentsDispatchContractError",
    );
  }

  const parsed = AgentsDispatchTickSummarySchema.safeParse(
    envelope.data.result.data,
  );
  if (!parsed.success) {
    throw ApplicationFailure.nonRetryable(
      `Invalid dispatch.tick payload: ${parsed.error.message}`,
      "AgentsDispatchContractError",
    );
  }

  return parsed.data;
}

export async function runAgentsDispatchTickActivity(
  input?: AgentsDispatchTickInput,
): Promise<AgentsDispatchTickSummary> {
  const bootstrap = BootstrapSchema.safeParse(Bun.env);
  if (!bootstrap.success) {
    throw ApplicationFailure.nonRetryable(
      "Agents dispatch bootstrap is missing (AGENTS_API_URL / AGENTS_SCHEDULER_TOKEN)",
      "AgentsDispatchBootstrapMissing",
    );
  }

  return executeAgentsDispatchTick({
    agentsApiUrl: bootstrap.data.AGENTS_API_URL,
    agentsToken: bootstrap.data.AGENTS_SCHEDULER_TOKEN,
    input,
    signal: Context.current().cancellationSignal,
  });
}

export const agentsDispatchActivities = {
  runAgentsDispatchTickActivity,
};

export type AgentsDispatchActivities = typeof agentsDispatchActivities;
