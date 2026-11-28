import { Loaded } from "@shepherdjerred/loaded";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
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
    throw new Error(message);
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
) {
  const lastError =
    client.getQueryState(["storm-stats", url])?.errorUpdatedAt ?? 0;
  return {
    queryKey: ["storm-stats", url],
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      if (url === null) throw new Error("Disabled query executed");
      return fetchApi(url, schema, signal);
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

export function useApiQuery<T>(url: string | null, schema: z.ZodType<T>) {
  const client = useQueryClient();
  const query = useQuery(apiQueryOptions(client, url, schema));
  return {
    state: Loaded.strict(Loaded.fromQuery(query)),
    refetch: () => {
      void query.refetch();
    },
  };
}
