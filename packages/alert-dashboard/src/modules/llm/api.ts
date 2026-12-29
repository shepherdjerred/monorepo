import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { z } from "zod";

import {
  BudgetPolicySchema,
  KillSwitchSchema,
  ModelAliasSchema,
  ProviderPrioritySchema,
  ProviderSchema,
  QuotaSnapshotSchema,
  ToggleKeyResponseSchema,
  TracePayloadHydrationSchema,
  VirtualKeyRecordSchema,
  type SetPriorityRequest,
  type ToggleKeyRequest,
  type UpsertAliasRequest,
  type UpsertBudgetRequest,
  type UpsertKillSwitchRequest,
} from "./schema.ts";
import {
  ApiErrorBodySchema,
  LlmApiError,
  UnconfirmedWriteError,
} from "#modules/llm/reports/api-error.ts";

const DeleteAliasResponseSchema = z.object({
  deleted: z.string(),
});

const SetPriorityResponseSchema = z.object({
  provider: ProviderSchema,
  priority: z.number().int(),
});

/** Reports run one after another, so the last panel may wait for minutes. */
const BUSY_RETRIES = 30;
const BUSY_WAIT_SECONDS = 2;
const BUSY_WAIT_LIMIT_SECONDS = 15;

/** Hub or the gateway is working on other reports and asks to come back. */
export function isBusy(error: unknown): boolean {
  return (
    error instanceof LlmApiError &&
    (error.status === 429 ||
      (error.status === 503 && error.retryAfter !== null))
  );
}

/** A panel keeps loading while the gateway is busy; other failures show. */
function retryBusy(failures: number, error: Error): boolean {
  return isBusy(error) && failures < BUSY_RETRIES;
}

function busyDelay(failures: number, error: Error): number {
  const asked = error instanceof LlmApiError ? error.retryAfter : null;
  return (
    1000 *
    Math.min(
      BUSY_WAIT_LIMIT_SECONDS,
      asked ?? BUSY_WAIT_SECONDS * (failures + 1),
    )
  );
}

function retryAfterOf(headers: Headers): number | null {
  const seconds = Number(headers.get("retry-after") ?? "");
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

function buildApiPath(path: string): string {
  if (path.startsWith("/api/llm")) {
    return path;
  }
  return path.startsWith("/") ? `/api/llm${path}` : `/api/llm/${path}`;
}

async function requestLlm(
  path: string,
  signal: AbortSignal | undefined,
): Promise<{ readonly body: unknown; readonly headers: Headers }> {
  const response = await globalThis.fetch(buildApiPath(path), {
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = ApiErrorBodySchema.safeParse(body);
    throw new LlmApiError(
      response.status,
      parsed.success
        ? parsed.data.error
        : `Request failed with HTTP ${String(response.status)}`,
      retryAfterOf(response.headers),
    );
  }
  return { body, headers: response.headers };
}

export async function fetchLlmJson<T extends z.ZodType>(
  path: string,
  schema: T,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  const { body } = await requestLlm(path, signal);
  return schema.parse(body);
}

/** One page of a list whose next page is named by a response header. */
export async function fetchLlmPage<T extends z.ZodType>(
  path: string,
  rowSchema: T,
  signal?: AbortSignal,
): Promise<{ rows: z.infer<T>[]; nextCursor: string | null }> {
  const { body, headers } = await requestLlm(path, signal);
  return {
    rows: z.array(rowSchema).parse(body),
    nextCursor: headers.get("x-next-cursor"),
  };
}

async function sendWrite(path: string, init: RequestInit): Promise<Response> {
  try {
    return await globalThis.fetch(buildApiPath(path), init);
  } catch (error: unknown) {
    throw new UnconfirmedWriteError(0, error);
  }
}

export async function fetchLlmOutcome<T extends z.ZodType>(
  path: string,
  schema: T,
  signal: AbortSignal,
) {
  try {
    return {
      kind: "data",
      value: await fetchLlmJson(path, schema, signal),
    } as const;
  } catch (error) {
    if (
      error instanceof LlmApiError &&
      [401, 403, 404, 501].includes(error.status)
    ) {
      return { kind: "unavailable", error } as const;
    }
    throw error;
  }
}

export async function mutateLlmJson<T extends z.ZodType>(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  schema: T,
  body?: unknown,
): Promise<z.infer<T>> {
  const response = await sendWrite(path, {
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsedBody: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsedError = ApiErrorBodySchema.safeParse(parsedBody);
    if (
      response.status === 504 ||
      (response.status >= 500 && !parsedError.success)
    ) {
      throw new UnconfirmedWriteError(response.status);
    }
    throw new LlmApiError(
      response.status,
      parsedError.success
        ? parsedError.data.error
        : `Mutation failed with HTTP ${String(response.status)}`,
    );
  }
  const parsed = schema.safeParse(parsedBody);
  if (!parsed.success) {
    throw new UnconfirmedWriteError(response.status, parsed.error);
  }
  return parsed.data;
}

export const llmQueryKeys = {
  all: ["llm"] as const,
  quotas: () => [...llmQueryKeys.all, "quotas"] as const,
  priorities: () => [...llmQueryKeys.all, "priorities"] as const,
  keys: () => [...llmQueryKeys.all, "keys"] as const,
  budgets: (keyId?: string) =>
    keyId === undefined
      ? ([...llmQueryKeys.all, "budgets"] as const)
      : ([...llmQueryKeys.all, "budgets", keyId] as const),
  aliases: () => [...llmQueryKeys.all, "aliases"] as const,
  killSwitches: () => [...llmQueryKeys.all, "kill-switches"] as const,
  tracePayload: (traceId: string, archiveKey?: string) =>
    [...llmQueryKeys.all, "trace-payload", traceId, archiveKey ?? ""] as const,
};

const REFRESH_MS = 30_000;

/**
 * Reports read many rows, so nothing repeats them on a timer: they are fetched
 * when a panel needs them, on Refresh, and when an old tab is looked at again.
 */
export const REPORT = {
  retry: retryBusy,
  retryDelay: busyDelay,
  staleTime: 60_000,
} as const;

export function llmQuotasQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.quotas(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/quotas", z.array(QuotaSnapshotSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function llmPrioritiesQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.priorities(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/priorities", z.array(ProviderPrioritySchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

/** Each key comes with what it spent this month, so this is a report too. */
export function llmKeysQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.keys(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/keys", z.array(VirtualKeyRecordSchema), signal),
    ...REPORT,
  });
}

export function llmBudgetsQuery(keyId?: string) {
  const suffix =
    keyId === undefined ? "" : `?key_id=${encodeURIComponent(keyId)}`;
  return queryOptions({
    queryKey: llmQueryKeys.budgets(keyId),
    queryFn: ({ signal }) =>
      fetchLlmJson(`/budgets${suffix}`, z.array(BudgetPolicySchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function llmAliasesQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.aliases(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/aliases", z.array(ModelAliasSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function llmKillSwitchesQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.killSwitches(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/kill-switches", z.array(KillSwitchSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function llmTracePayloadQuery(traceId: string, archiveKey?: string) {
  const suffix =
    archiveKey === undefined || archiveKey === ""
      ? ""
      : `?archive_key=${encodeURIComponent(archiveKey)}`;
  return queryOptions({
    queryKey: llmQueryKeys.tracePayload(traceId, archiveKey),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/traces/${encodeURIComponent(traceId)}/payload${suffix}`,
        TracePayloadHydrationSchema,
        signal,
      ),
    enabled: traceId.trim().length > 0,
    ...REPORT,
  });
}

/** A policy change also shows in the change log, so each write refreshes all. */
export function useRefreshLlm(
  queryKey: QueryKey = llmQueryKeys.all,
): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey });
}

/** A failed write refreshes too: it may have been made without an answer. */
export function useLlmMutation<TInput, TResult>(
  mutationFn: (input: TInput) => Promise<TResult>,
  queryKey?: QueryKey,
) {
  const refresh = useRefreshLlm(queryKey);
  return useMutation({
    mutationFn,
    onSuccess: refresh,
    onError: () => {
      // The reason shows at once; the lists may take a while.
      void refresh();
    },
  });
}

export function useToggleVirtualKey() {
  return useLlmMutation(
    (input: { readonly id: string; readonly body?: ToggleKeyRequest }) =>
      mutateLlmJson(
        `/keys/${encodeURIComponent(input.id)}/toggle`,
        "POST",
        ToggleKeyResponseSchema,
        input.body,
      ),
  );
}

export function useUpsertBudget() {
  return useLlmMutation((input: UpsertBudgetRequest) =>
    mutateLlmJson("/budgets", "POST", BudgetPolicySchema, input),
  );
}

export function useUpsertAlias() {
  return useLlmMutation((input: UpsertAliasRequest) =>
    mutateLlmJson("/aliases", "POST", ModelAliasSchema, input),
  );
}

export function useDeleteAlias() {
  return useLlmMutation((alias: string) =>
    mutateLlmJson(
      `/aliases/${encodeURIComponent(alias)}`,
      "DELETE",
      DeleteAliasResponseSchema,
    ),
  );
}

export function useUpsertKillSwitch() {
  return useLlmMutation((input: UpsertKillSwitchRequest) =>
    mutateLlmJson("/kill-switches", "POST", KillSwitchSchema, input),
  );
}

export function useSetPriority() {
  return useLlmMutation((input: SetPriorityRequest) =>
    mutateLlmJson("/priorities", "POST", SetPriorityResponseSchema, input),
  );
}
