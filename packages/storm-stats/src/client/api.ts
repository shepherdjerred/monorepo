import { Loaded } from "@shepherdjerred/loaded";
import { createContext, useContext } from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  buildPlayersSearchParams,
  buildStaffQuerySearch,
  type PlayersRouteQuery,
  type StaffQueryFilters,
} from "./router.ts";

export function buildPlayersApiUrl(query: PlayersRouteQuery): string {
  return `/api/v1/players?${buildPlayersSearchParams(query, false).toString()}`;
}
export function buildStaffQueryApiUrl(filters: StaffQueryFilters): string {
  return `/api/staff/query${buildStaffQuerySearch(filters)}`;
}
export function buildPlayerApiUrl(id: string): string {
  return `/api/v1/players/${encodeURIComponent(id)}`;
}
export function buildStaffPlayerApiUrl(id: string): string {
  return `/api/staff/players/${encodeURIComponent(id)}`;
}
export function buildStaffPlayerRawUrl(id: string): string {
  return `/api/staff/players/${encodeURIComponent(id)}/raw`;
}

export const QUERY_STALE_TIME_MS = 30_000;
export const QUERY_ERROR_RETRY_MS = 30_000;
export const QUERY_POLL_INTERVAL_MS = 60_000;

const ErrorEnvelopeSchema = z.object({ error: z.string() });

export const ViewerRoleContext = createContext<ViewerRole | undefined>(
  undefined,
);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
}

export type ApiAccess = "viewer" | "staff" | "public";
export type ApiOutcome<T> =
  | { readonly kind: "data"; readonly value: T }
  | { readonly kind: "denied"; readonly error: ApiError };

export function projectApiQuery<T>(
  query: {
    readonly data: ApiOutcome<T> | undefined;
    readonly error: unknown;
    readonly isFetching: boolean;
  },
  access: ApiAccess,
) {
  const state = Loaded.flatMap(Loaded.fromQuery(query), (outcome) =>
    outcome.kind === "denied"
      ? Loaded.failed(outcome.error)
      : Loaded.done(outcome.value),
  );
  return access === "public" ? state : Loaded.strict(state);
}

export async function fetchApi<T>(
  url: string,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text.trim().length === 0 ? undefined : (JSON.parse(text) as unknown);
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const parsed = ErrorEnvelopeSchema.safeParse(body);
    const message =
      parsed.success && parsed.data.error.length > 0
        ? parsed.data.error
        : response.status === 404
          ? "Requested record was not found."
          : response.status === 401 || response.status === 403
            ? "Access denied for this analytics endpoint."
            : `Request failed (HTTP ${String(response.status)})`;
    throw new ApiError(message, response.status);
  }
  const validated = schema.safeParse(body);
  if (!validated.success)
    throw new Error(
      `Response validation failed: ${validated.error.issues[0]?.message ?? "invalid payload"}`,
    );
  return validated.data;
}

export function apiQueryOptions<T>(
  client: QueryClient,
  url: string | null,
  schema: z.ZodType<T>,
  role?: ViewerRole,
) {
  const lastError =
    client.getQueryState(["storm-stats", role, url])?.errorUpdatedAt ?? 0;
  return {
    queryKey: ["storm-stats", role, url],
    queryFn: async ({
      signal,
    }: {
      signal: AbortSignal;
    }): Promise<ApiOutcome<T>> => {
      if (url === null) throw new Error("Disabled query executed");
      try {
        return { kind: "data", value: await fetchApi(url, schema, signal) };
      } catch (error) {
        // A public pause responds with 503. Cache access failures as data so a
        // later transient error cannot restore an earlier authorized response.
        if (
          error instanceof ApiError &&
          (error.httpStatus === 401 ||
            error.httpStatus === 403 ||
            error.httpStatus === 503)
        ) {
          return { kind: "denied", error };
        }
        throw error;
      }
    },
    enabled: url !== null,
    staleTime: QUERY_STALE_TIME_MS,
    retry: false,
    retryOnMount:
      lastError === 0 || Date.now() - lastError >= QUERY_ERROR_RETRY_MS,
    refetchInterval: QUERY_POLL_INTERVAL_MS,
    refetchOnMount: true as const,
    refetchOnWindowFocus: true as const,
  };
}

export function useApiQuery<T>(
  url: string | null,
  schema: z.ZodType<T>,
  access: ApiAccess = "public",
  viewerRole?: ViewerRole,
) {
  const client = useQueryClient();
  const contextRole = useContext(ViewerRoleContext);
  const role = viewerRole ?? contextRole;
  const query = useQuery({
    ...apiQueryOptions(client, url, schema, role),
    ...(access === "staff" ? { gcTime: 0 } : {}),
  });
  return {
    state: projectApiQuery(query, access),
    refetch: () => {
      void query.refetch();
    },
  };
}
