import { Loaded, type LoadedError } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import type { z } from "zod";
import { apiRequest, type ApiFailure } from "./api.ts";

/**
 * One GET whose result a section renders. `url === null` skips the request (the section is off or
 * its server is not known yet). A new URL aborts the previous request.
 */
export function useLoad<T>(
  url: string | null,
  schema: z.ZodType<T>,
  owner?: string,
) {
  const query = useQuery({
    queryKey: ["streambot", url, owner],
    enabled: url !== null,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (url === null) throw new Error("A disabled request was executed");
      return requestQuery(url, schema, signal);
    },
  });
  const state = projectRequest(Loaded.fromQuery(query));
  return {
    state,
    retry: () => {
      if (url !== null) void query.refetch();
    },
  };
}

export function requestFailure(errors: readonly LoadedError[]): ApiFailure {
  if (errors.length === 0) throw new Error("A request failure is missing");
  const error = errors[0]?.error;
  if (!(error instanceof RequestFailure)) throw error;
  return error.failure;
}

/** Cached data cannot survive an authorization rejection. */
export function failClosedOnAuthorization<T>(loaded: Loaded<T>): Loaded<T> {
  if (loaded.status !== "degraded") return loaded;
  return loaded.errors.some(({ error }) => isAuthorizationFailure(error))
    ? Loaded.strict(loaded)
    : loaded;
}

export function isAuthorizationFailure(error: unknown): boolean {
  return (
    error instanceof RequestFailure &&
    (error.failure.status === 401 ||
      error.failure.status === 403 ||
      error.failure.code === "playlist_missing")
  );
}

export type RequestResult<T> =
  | { readonly kind: "allowed"; readonly data: T }
  | { readonly kind: "denied"; readonly failure: ApiFailure };

/** Keep a denial in Query's cache so a later transient failure cannot restore prior data. */
export async function requestQuery<T>(
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<RequestResult<T>> {
  const result = await apiRequest(url, schema, { signal });
  if (result.ok) return { kind: "allowed", data: result.data };
  const error = new RequestFailure(result.failure);
  if (isAuthorizationFailure(error))
    return { kind: "denied", failure: result.failure };
  throw error;
}

export function projectRequest<T>(loaded: Loaded<RequestResult<T>>): Loaded<T> {
  const { flatMap } = Loaded;
  return flatMap(loaded, (result) =>
    result.kind === "allowed"
      ? Loaded.done(result.data)
      : Loaded.failed(new RequestFailure(result.failure)),
  );
}

export class RequestFailure extends Error {
  constructor(readonly failure: ApiFailure) {
    super(failure.message);
  }
}
