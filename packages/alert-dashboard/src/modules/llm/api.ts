import { searchText, zodSearch } from "@shepherdjerred/console-client";
import {
  queryOptions,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";

import {
  BudgetPolicySchema,
  CreateVirtualKeyResponseSchema,
  DailySpendRowSchema,
  KillSwitchSchema,
  ModelAliasSchema,
  ProviderPrioritySchema,
  ProviderSchema,
  QuotaSnapshotSchema,
  SpendSummaryRowSchema,
  ToggleKeyResponseSchema,
  TraceArchiveRowSchema,
  TracePayloadHydrationSchema,
  VirtualKeyRecordSchema,
  type CreateVirtualKeyInput,
  type DailySpendQuery,
  type SetPriorityRequest,
  type SpendQuery,
  type ToggleKeyRequest,
  type TracesQuery,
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

function buildApiPath(path: string): string {
  if (path.startsWith("/api/llm")) {
    return path;
  }
  return path.startsWith("/") ? `/api/llm${path}` : `/api/llm/${path}`;
}

export async function fetchLlmJson<T extends z.ZodType>(
  path: string,
  schema: T,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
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
    );
  }
  return schema.parse(body);
}

async function sendWrite(path: string, init: RequestInit): Promise<Response> {
  try {
    return await globalThis.fetch(buildApiPath(path), init);
  } catch (error: unknown) {
    throw new UnconfirmedWriteError(0, error);
  }
}

export async function mutateLlmJson<T extends z.ZodType>(
  path: string,
  method: "POST" | "PUT" | "DELETE",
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

function serializeTracesQuery(params?: TracesQuery): string {
  if (params === undefined) return "";
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.provider !== undefined) search.set("provider", params.provider);
  if (params.billing_mode !== undefined) {
    search.set("billing_mode", params.billing_mode);
  }
  if (params.caller !== undefined && params.caller.trim() !== "") {
    search.set("caller", params.caller.trim());
  }
  if (params.session_id !== undefined && params.session_id.trim() !== "") {
    search.set("session_id", params.session_id.trim());
  }
  const encoded = search.toString();
  return encoded === "" ? "" : `?${encoded}`;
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
  traces: (params?: TracesQuery) =>
    [...llmQueryKeys.all, "traces", serializeTracesQuery(params)] as const,
  tracePayload: (traceId: string, archiveKey?: string) =>
    [...llmQueryKeys.all, "trace-payload", traceId, archiveKey ?? ""] as const,
  spend: (params?: SpendQuery) =>
    [...llmQueryKeys.all, "spend", params?.since ?? ""] as const,
  dailySpend: (params?: DailySpendQuery) =>
    [
      ...llmQueryKeys.all,
      "spend-daily",
      params?.since ?? "",
      params?.until ?? "",
    ] as const,
};

const REFRESH_MS = 30_000;
const TRACE_REFRESH_MS = 15_000;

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

export function llmKeysQuery() {
  return queryOptions({
    queryKey: llmQueryKeys.keys(),
    queryFn: ({ signal }) =>
      fetchLlmJson("/keys", z.array(VirtualKeyRecordSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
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

export const llmTracesSearch = zodSearch({
  traceId: searchText,
});

export function llmTracesQuery(params?: TracesQuery) {
  const suffix = serializeTracesQuery(params);
  return queryOptions({
    queryKey: llmQueryKeys.traces(params),
    queryFn: ({ signal }) =>
      fetchLlmJson(`/traces${suffix}`, z.array(TraceArchiveRowSchema), signal),
    retry: false,
    refetchInterval: TRACE_REFRESH_MS,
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
    retry: false,
  });
}

export function llmSpendQuery(params?: SpendQuery) {
  const suffix =
    params?.since === undefined
      ? ""
      : `?since=${encodeURIComponent(params.since)}`;
  return queryOptions({
    queryKey: llmQueryKeys.spend(params),
    queryFn: ({ signal }) =>
      fetchLlmJson(`/spend${suffix}`, z.array(SpendSummaryRowSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

/** Server-side daily rollup of every spend event; the gateway defaults to the last 30 days. */
export function llmDailySpendQuery(params?: DailySpendQuery) {
  const search = new URLSearchParams();
  if (params?.since !== undefined) search.set("since", params.since);
  if (params?.until !== undefined) search.set("until", params.until);
  const suffix = search.size === 0 ? "" : `?${search.toString()}`;
  return queryOptions({
    queryKey: llmQueryKeys.dailySpend(params),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/spend/daily${suffix}`,
        z.array(DailySpendRowSchema),
        signal,
      ),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function useCreateVirtualKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateVirtualKeyInput) =>
      mutateLlmJson("/keys", "POST", CreateVirtualKeyResponseSchema, input),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: llmQueryKeys.keys() }),
        queryClient.invalidateQueries({ queryKey: llmQueryKeys.budgets() }),
      ]);
    },
  });
}

export function useToggleVirtualKey() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      readonly id: string;
      readonly body?: ToggleKeyRequest;
    }) =>
      mutateLlmJson(
        `/keys/${encodeURIComponent(input.id)}/toggle`,
        "POST",
        ToggleKeyResponseSchema,
        input.body,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: llmQueryKeys.keys() });
    },
  });
}

export function useUpsertBudget() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertBudgetRequest) =>
      mutateLlmJson("/budgets", "POST", BudgetPolicySchema, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: llmQueryKeys.budgets() });
    },
  });
}

export function useUpsertAlias() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertAliasRequest) =>
      mutateLlmJson("/aliases", "POST", ModelAliasSchema, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: llmQueryKeys.aliases() });
    },
  });
}

export function useDeleteAlias() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (alias: string) =>
      mutateLlmJson(
        `/aliases/${encodeURIComponent(alias)}`,
        "DELETE",
        DeleteAliasResponseSchema,
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: llmQueryKeys.aliases() });
    },
  });
}

export function useUpsertKillSwitch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpsertKillSwitchRequest) =>
      mutateLlmJson("/kill-switches", "POST", KillSwitchSchema, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: llmQueryKeys.killSwitches(),
      });
    },
  });
}

export function useSetPriority() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetPriorityRequest) =>
      mutateLlmJson("/priorities", "POST", SetPriorityResponseSchema, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: llmQueryKeys.priorities(),
      });
    },
  });
}
