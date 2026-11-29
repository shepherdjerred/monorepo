import {
  keepPreviousData,
  QueryCache,
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagValueKeyIssue } from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import { FlagValueSchema } from "@shepherdjerred/flags/schema.ts";

const DeploymentSummarySchema = z.strictObject({
  id: z.string(),
  revision: z.number().int(),
  flagCount: z.number().int(),
});

const DocumentSchema = z.strictObject({
  id: z.string(),
  revision: z.number().int(),
  flags: z.array(FlagValueSchema),
});

const ConflictSchema = z.strictObject({
  error: z.string(),
  revision: z.number().int(),
  flags: z.array(FlagValueSchema),
});

/** The 400 a write gets when a value fails its registry schema (see `README.md`). */
const InvalidValuesSchema = z.strictObject({
  error: z.string(),
  issues: z.array(
    z.strictObject({ key: z.string(), path: z.string(), message: z.string() }),
  ),
});

export type DeploymentDocument = z.infer<typeof DocumentSchema>;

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

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  return text.length === 0 ? undefined : (JSON.parse(text) as unknown);
}

const ErrorBodySchema = z.object({ error: z.string() });

function errorMessage(body: unknown, status: number): string {
  const parsed = ErrorBodySchema.safeParse(body);
  return parsed.success
    ? parsed.data.error
    : `Request failed (${String(status)})`;
}

class FlagsReadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "FlagsReadError";
  }
}

async function getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(path);
  if (response.ok) return schema.parse(await readJson(response));
  let body: unknown;
  try {
    body = await readJson(response);
  } catch {
    // HTTP status still identifies a refused read even if the error body
    // comes from a proxy instead of the JSON API.
  }
  throw new FlagsReadError(
    errorMessage(body, response.status),
    response.status,
  );
}

const ListedSchema = z.array(
  z.object({ id: z.string(), revision: z.number() }),
);
const RevisionSchema = z.object({ revision: z.number() });
const DocumentKeySchema = z.tuple([
  z.literal("document"),
  z.string(),
  z.string(),
]);

/**
 * Keeps the summaries in step with edits. The deployment list and the drift
 * report never refetch on their own; when a document arrives at a revision the
 * list does not show (someone saved), both are refreshed.
 */
function keepSummariesFresh(queryClient: QueryClient): void {
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const key = DocumentKeySchema.safeParse(event.query.queryKey);
    const saved = RevisionSchema.safeParse(event.action.data);
    const listed = ListedSchema.safeParse(
      queryClient.getQueryData(["deployments"]),
    );
    if (!key.success || !saved.success || !listed.success) return;
    const [, catalog, stage] = key.data;
    const id = `${catalog}/${stage}`;
    const known = listed.data.find((entry) => entry.id === id);
    if (known === undefined || known.revision === saved.data.revision) return;
    void queryClient.invalidateQueries({ queryKey: ["deployments"] });
    void queryClient.invalidateQueries({ queryKey: ["diff"] });
  });
}

/**
 * The page's query client. Documents change only through this UI, which
 * invalidates what it writes, so nothing refetches on its own.
 */
export function createQueryClient(): QueryClient {
  const queryClient = new QueryClient({
    queryCache: new QueryCache({
      onError: (error, query) => {
        if (
          error instanceof FlagsReadError &&
          [401, 403, 404].includes(error.status) &&
          query.state.data !== undefined
        ) {
          // Keep the refusal visible and discard the last usable response.
          // The next transient failure must have no old data to restore.
          query.setState({ data: undefined, dataUpdatedAt: 0 });
        }
      },
    }),
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  keepSummariesFresh(queryClient);
  return queryClient;
}

export function useDeployments() {
  return useQuery({
    queryKey: ["deployments"],
    queryFn: async () => {
      const body = await getJson(
        "/v1/deployments",
        z.strictObject({ deployments: z.array(DeploymentSummarySchema) }),
      );
      return body.deployments;
    },
  });
}

/**
 * `useDocument`'s key and fetch, for views that read several deployments at
 * once (`useQueries`) and share its cache.
 */
export function documentQuery(catalog: string, stage: string) {
  return {
    queryKey: ["document", catalog, stage],
    queryFn: () =>
      getJson(
        `/v1/deployments/${encodeURIComponent(catalog)}/${encodeURIComponent(stage)}`,
        DocumentSchema,
      ),
  };
}

/**
 * One deployment's document. While another deployment loads, `data` stays the
 * previous document and `isPlaceholderData` is true, so the table does not
 * blank out between deployments.
 */
export function useDocument(catalog: string, stage: string) {
  return useQuery({
    ...documentQuery(catalog, stage),
    placeholderData: keepPreviousData,
  });
}

/** Reads one management endpoint and parses it with `schema`. */
export function readEndpoint<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  return getJson(path, schema);
}

export function useApplyFlag(catalog: string, stage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      readonly expectedRevision: number;
      readonly flag: FlagValue;
    }): Promise<ApplyResult> => {
      const response = await fetch(
        `/v1/deployments/${encodeURIComponent(catalog)}/${encodeURIComponent(stage)}/apply`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRevision: input.expectedRevision,
            flags: [input.flag],
          }),
        },
      );
      const body = await readJson(response);
      if (response.status === 409) {
        const conflict = ConflictSchema.parse(body);
        return {
          kind: "conflict",
          revision: conflict.revision,
          flags: conflict.flags,
        };
      }
      if (response.status === 400) {
        const invalid = InvalidValuesSchema.safeParse(body);
        if (invalid.success) {
          return {
            kind: "invalid",
            error: invalid.data.error,
            issues: invalid.data.issues,
          };
        }
      }
      if (!response.ok) throw new Error(errorMessage(body, response.status));
      const saved = z.strictObject({ revision: z.number().int() }).parse(body);
      return { kind: "saved", revision: saved.revision };
    },
    onSuccess: (result) => {
      if (result.kind !== "saved") return;
      void queryClient.invalidateQueries({
        queryKey: ["document", catalog, stage],
      });
    },
  });
}
