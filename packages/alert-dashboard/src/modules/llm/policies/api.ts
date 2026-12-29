import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import {
  fetchLlmJson,
  fetchLlmOutcome,
  llmQueryKeys,
  mutateLlmJson,
  useLlmMutation,
  useRefreshLlm,
} from "#modules/llm/api.ts";
import type {
  RotateKeyRequestSchema,
  UpdateKeyRequestSchema,
} from "#modules/llm/reports/query-schema.ts";
import { UnconfirmedWriteError } from "#modules/llm/reports/api-error.ts";
import { AuditEntrySchema } from "#modules/llm/reports/schema.ts";
import {
  CreateVirtualKeyResponseSchema,
  SharedBudgetSchema,
  VirtualKeyRecordSchema,
  type CreateVirtualKeyInput,
  type UpsertSharedBudgetRequestSchema,
} from "#modules/llm/schema.ts";

const REFRESH_MS = 30_000;
const AUDIT_PAGE = 25;

const sharedBudgetsKey = [...llmQueryKeys.all, "shared-budgets"] as const;

export function sharedBudgetsQuery() {
  return queryOptions({
    queryKey: sharedBudgetsKey,
    queryFn: ({ signal }) =>
      fetchLlmOutcome("/shared-budgets", z.array(SharedBudgetSchema), signal),
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

/** Newest first. The cursor is the last entry of the page before. */
export function auditLogQuery() {
  return infiniteQueryOptions({
    queryKey: [...llmQueryKeys.all, "audit-log"],
    queryFn: ({ signal, pageParam }) =>
      fetchLlmJson(
        `/audit-log?limit=${String(AUDIT_PAGE)}${pageParam === "" ? "" : `&before=${pageParam}`}`,
        z.array(AuditEntrySchema),
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page) =>
      page.length < AUDIT_PAGE ? undefined : page.at(-1)?.id,
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function useUpdateKey(id: string) {
  return useLlmMutation((input: z.infer<typeof UpdateKeyRequestSchema>) =>
    mutateLlmJson(
      `/keys/${encodeURIComponent(id)}`,
      "PATCH",
      VirtualKeyRecordSchema,
      input,
    ),
  );
}

export function useSaveSharedBudget() {
  return useLlmMutation(
    (input: z.infer<typeof UpsertSharedBudgetRequestSchema>) =>
      mutateLlmJson("/shared-budgets", "POST", SharedBudgetSchema, input),
  );
}

export function useDeletePolicy(
  kind: "keys" | "budgets" | "shared-budgets" | "kill-switches",
) {
  return useLlmMutation((id: string) =>
    mutateLlmJson(
      `/${kind}/${encodeURIComponent(id)}`,
      "DELETE",
      z.object({ deleted: z.string() }),
    ),
  );
}

type IssuedKey = z.infer<typeof CreateVirtualKeyResponseSchema>;

const LOST_NEW_KEY =
  "The gateway did not confirm the new key, and no secret was received. Check the list of keys before you try again. If the key is there, its secret is lost, so rotate or delete it.";
const LOST_ROTATION =
  "The gateway did not confirm the rotation, and no new secret was received. Check the change log. If it shows the rotation, the new secret is lost, so rotate again. That stops the secret in use now at once.";

/**
 * Creates or rotates a key. The gateway returns the secret once, so it lives
 * only in the calling component: a mutation would keep it in Query's cache.
 */
export function useIssueSecret() {
  const refresh = useRefreshLlm();
  const [issued, setIssued] = useState<IssuedKey | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function request(
    path: string,
    body: unknown,
    lost: string,
  ): Promise<boolean> {
    setPending(true);
    setError(null);
    try {
      setIssued(
        await mutateLlmJson(path, "POST", CreateVirtualKeyResponseSchema, body),
      );
    } catch (error_: unknown) {
      setError(
        error_ instanceof UnconfirmedWriteError
          ? new Error(lost, { cause: error_ })
          : error_ instanceof Error
            ? error_
            : new Error("The request failed."),
      );
      void refresh();
      return false;
    } finally {
      setPending(false);
    }
    await refresh();
    return true;
  }

  return {
    issued,
    pending,
    error,
    clearError: () => {
      setError(null);
    },
    forget: () => {
      setIssued(null);
    },
    create: (input: CreateVirtualKeyInput) =>
      request("/keys", input, LOST_NEW_KEY),
    rotate: (id: string, input: z.infer<typeof RotateKeyRequestSchema>) =>
      request(`/keys/${encodeURIComponent(id)}/rotate`, input, LOST_ROTATION),
  };
}
