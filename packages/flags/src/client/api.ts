import {
  keepPreviousData,
  matchQuery,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createConsoleQueryClient } from "@shepherdjerred/console-client";
import { TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { z } from "zod";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagValueKeyIssue } from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import type { AppRouter } from "@shepherdjerred/flags/trpc-contract.ts";
import {
  createFlagsTRPCClient,
  useTRPC,
  useTRPCClient,
  type FlagsTRPCClient,
} from "./trpc.ts";

export type DeploymentDocument = {
  readonly id: string;
  readonly revision: number;
  readonly flags: readonly FlagValue[];
};

export type ApplyResult =
  | { readonly kind: "saved"; readonly revision: number }
  | {
      readonly kind: "conflict";
      readonly revision: number;
      readonly flags: readonly FlagValue[];
    }
  | {
      readonly kind: "invalid";
      readonly error: string;
      readonly issues: readonly FlagValueKeyIssue[];
    };

/** `catalog/stage`, the id the management API names a deployment by. */
export function deploymentIdOf(catalog: string, stage: string): string {
  return `${catalog}/${stage}`;
}

const HttpStatusSchema = z.object({ httpStatus: z.number() });

/** The HTTP status a failed call carried, when the server answered at all. */
export function httpStatusOf(error: unknown): number | undefined {
  if (!(error instanceof TRPCClientError)) return undefined;
  const data: unknown = error.data;
  return HttpStatusSchema.safeParse(data).data?.httpStatus;
}

const ListedSchema = z.array(
  z.object({ id: z.string(), revision: z.number() }),
);
const SavedDocumentSchema = z.object({ id: z.string(), revision: z.number() });

/**
 * Keeps the summaries in step with edits. The deployment list and the drift
 * report never refetch on their own; when a document arrives at a revision the
 * list does not show (someone saved), both are refreshed.
 */
function keepSummariesFresh(
  queryClient: QueryClient,
  trpcClient: FlagsTRPCClient,
): void {
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  const documents = trpc.deployments.get.queryFilter();
  const listKey = trpc.deployments.list.queryKey();
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!matchQuery(documents, event.query)) return;
    const saved = SavedDocumentSchema.safeParse(event.action.data);
    const listed = ListedSchema.safeParse(queryClient.getQueryData(listKey));
    if (!saved.success || !listed.success) return;
    const known = listed.data.find((entry) => entry.id === saved.data.id);
    if (known === undefined || known.revision === saved.data.revision) return;
    void queryClient.invalidateQueries({ queryKey: listKey });
    void queryClient.invalidateQueries(trpc.diff.queryFilter());
    void queryClient.invalidateQueries(trpc.exceptions.queryFilter());
  });
}

/**
 * The page's query client. Queries stay fresh until invalidated by local
 * mutations or the live SSE change stream (`connectFlagsLiveUpdates`).
 */
export function createQueryClient(): QueryClient {
  return createConsoleQueryClient(
    {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
    (error, query) => {
      const status = httpStatusOf(error);
      if (
        status !== undefined &&
        [401, 403, 404].includes(status) &&
        query.state.data !== undefined
      ) {
        // Keep the refusal visible and discard the last usable response.
        // The next transient failure must have no old data to restore.
        query.setState({ data: undefined, dataUpdatedAt: 0 });
      }
    },
  );
}

/** The query client and tRPC client one page (or one test) shares. */
export function createFlagsData(
  trpcClient: FlagsTRPCClient = createFlagsTRPCClient(),
): { readonly queryClient: QueryClient; readonly trpcClient: FlagsTRPCClient } {
  const queryClient = createQueryClient();
  keepSummariesFresh(queryClient, trpcClient);
  return { queryClient, trpcClient };
}

/**
 * Subscribes to the management SSE change stream (`events.changes`) and
 * invalidates affected deployment, flag, audit history, and overview queries
 * when any operator or machine caller mutates flags. Re-syncs after a drop.
 */
export function connectFlagsLiveUpdates(
  queryClient: QueryClient,
  trpcClient: FlagsTRPCClient,
): () => void {
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  let needsResync = false;

  const invalidateAll = (): void => {
    void queryClient.invalidateQueries(trpc.deployments.list.queryFilter());
    void queryClient.invalidateQueries(trpc.deployments.get.queryFilter());
    void queryClient.invalidateQueries(trpc.deployments.metadata.queryFilter());
    void queryClient.invalidateQueries(trpc.flags.get.queryFilter());
    void queryClient.invalidateQueries(trpc.flags.history.queryFilter());
    void queryClient.invalidateQueries(trpc.diff.queryFilter());
    void queryClient.invalidateQueries(trpc.archive.queryFilter());
    void queryClient.invalidateQueries(trpc.exceptions.queryFilter());
  };

  const subscription = trpcClient.events.changes.subscribe(undefined, {
    onData: (event) => {
      const { deployment } = event;
      void queryClient.invalidateQueries(trpc.deployments.list.queryFilter());
      void queryClient.invalidateQueries(
        trpc.deployments.get.queryFilter({ deployment }),
      );
      void queryClient.invalidateQueries(
        trpc.deployments.metadata.queryFilter({ deployment }),
      );
      for (const key of event.keys) {
        void queryClient.invalidateQueries(
          trpc.flags.get.queryFilter({ deployment, key }),
        );
        void queryClient.invalidateQueries(
          trpc.flags.history.infiniteQueryFilter({ deployment, key }),
        );
      }
      void queryClient.invalidateQueries(trpc.diff.queryFilter());
      void queryClient.invalidateQueries(trpc.exceptions.queryFilter());
      if (event.kind === "retire" || event.kind === "create-missing") {
        void queryClient.invalidateQueries(trpc.archive.queryFilter());
      }
    },
    onConnectionStateChange: (state) => {
      if (state.state === "connecting" && state.error !== null) {
        needsResync = true;
      } else if (needsResync && state.state === "pending") {
        needsResync = false;
        invalidateAll();
      }
    },
  });

  return () => {
    subscription.unsubscribe();
  };
}

export function useDeployments() {
  const trpc = useTRPC();
  return useQuery(trpc.deployments.list.queryOptions());
}

/**
 * One deployment's document. While another deployment loads, `data` stays the
 * previous document and `isPlaceholderData` is true, so the table does not
 * blank out between deployments.
 */
export function useDocument(catalog: string, stage: string) {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.deployments.get.queryOptions({
      deployment: deploymentIdOf(catalog, stage),
    }),
    placeholderData: keepPreviousData,
  });
}

export function useApplyFlag(catalog: string, stage: string) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const deployment = deploymentIdOf(catalog, stage);
  return useMutation({
    mutationKey: trpc.deployments.applyFlags.mutationKey(),
    mutationFn: async (input: {
      readonly expectedRevision: number;
      readonly flag: FlagValue;
    }): Promise<ApplyResult> => {
      const outcome = await client.deployments.applyFlags.mutate({
        deployment,
        expectedRevision: input.expectedRevision,
        flags: [input.flag],
      });
      return outcome.kind === "invalid"
        ? {
            kind: "invalid",
            error: "invalid flag values",
            issues: outcome.issues,
          }
        : outcome;
    },
    onSuccess: (result) => {
      if (result.kind !== "saved") return;
      void queryClient.invalidateQueries({
        queryKey: trpc.deployments.get.queryKey({ deployment }),
      });
    },
  });
}
