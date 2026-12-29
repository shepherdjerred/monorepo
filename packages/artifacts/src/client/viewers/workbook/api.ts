import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded";
import { TRPCClientError } from "@trpc/client";
import { z } from "zod";
import type { WorkbookView } from "#shared/workbook-procedures.ts";
import { useTRPC, useTRPCClient } from "#client/data/api.ts";

const WorkbookErrorCodeSchema = z.object({ code: z.string() });

export function workbookErrorCode(error: unknown): string | undefined {
  if (!(error instanceof TRPCClientError)) return undefined;
  const data: unknown = error.data;
  return WorkbookErrorCodeSchema.safeParse(data).data?.code;
}

export function useWorkbook(
  artifactId: string,
  revision: number | undefined,
  poll: boolean,
) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const input = { artifactId, ...(revision === undefined ? {} : { revision }) };
  return useQuery<QueryOutcome<WorkbookView>>({
    queryKey: trpc.workbooks.read.queryKey(input),
    refetchInterval: poll && revision === undefined ? 20_000 : false,
    async queryFn({ signal }) {
      try {
        return {
          kind: "data",
          value: await client.workbooks.read.query(input, { signal }),
        };
      } catch (error) {
        const code = workbookErrorCode(error);
        if (
          code === "NOT_FOUND" ||
          code === "FORBIDDEN" ||
          code === "UNAUTHORIZED"
        ) {
          return {
            kind: "unavailable",
            error:
              error instanceof Error
                ? error
                : new Error("This workbook is unavailable."),
          };
        }
        throw error;
      }
    },
  });
}

export function useSaveWorkbook() {
  const trpc = useTRPC();
  const cache = useQueryClient();
  return useMutation(
    trpc.workbooks.applyOps.mutationOptions({
      async onSuccess(saved) {
        const queryKey = trpc.workbooks.read.queryKey({
          artifactId: saved.artifactId,
        });
        await cache.cancelQueries({ queryKey, exact: true });
        cache.setQueryData<QueryOutcome<WorkbookView>>(queryKey, (existing) =>
          existing?.kind === "data" && existing.value.revision > saved.revision
            ? existing
            : { kind: "data", value: saved },
        );
        void cache.invalidateQueries({
          queryKey: trpc.artifacts.get.queryKey({ id: saved.artifactId }),
        });
        void cache.invalidateQueries({
          queryKey: trpc.artifacts.versions.queryKey({ id: saved.artifactId }),
        });
      },
    }),
  );
}

export function useSubmitWorkbook() {
  const trpc = useTRPC();
  const cache = useQueryClient();
  return useMutation(
    trpc.workbooks.submit.mutationOptions({
      onSuccess(submitted, input) {
        const queryKey = trpc.workbooks.read.queryKey({
          artifactId: input.artifactId,
        });
        cache.setQueryData<QueryOutcome<WorkbookView>>(queryKey, (existing) => {
          if (existing?.kind !== "data") return existing;
          return {
            kind: "data",
            value: {
              ...existing.value,
              inputRequests: existing.value.inputRequests.map((request) =>
                request.id === submitted.id ? submitted : request,
              ),
            },
          };
        });
        void cache.invalidateQueries({ queryKey });
        void cache.invalidateQueries({
          queryKey: trpc.threads.list.queryKey({
            artifactId: input.artifactId,
          }),
        });
        void cache.invalidateQueries({
          queryKey: trpc.feedback.pending.pathKey(),
        });
      },
    }),
  );
}
