import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import type { z } from "zod";
import { apiRequest, type ApiFailure } from "./api.ts";

export type Load<T> =
  | { readonly status: "loading" }
  | { readonly status: "done"; readonly data: T }
  | { readonly status: "failed"; readonly failure: ApiFailure };

/**
 * One GET whose result a section renders. `url === null` skips the request (the section is off or
 * its server is not known yet). A new URL aborts the previous request.
 */
export function useLoad<T>(url: string | null, schema: z.ZodType<T>) {
  const query = useQuery({
    queryKey: ["streambot", url],
    enabled: url !== null,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (url === null) throw new Error("A disabled request was executed");
      const result = await apiRequest(url, schema, { signal });
      if (!result.ok) throw new RequestFailure(result.failure);
      return result.data;
    },
  });
  const loaded: Loaded<T> = query.isFetching
    ? Loaded.loading()
    : Loaded.strict(Loaded.fromQuery(query));
  const state = legacyLoad(loaded);
  return {
    state,
    loaded,
    retry: () => {
      if (url !== null) void query.refetch();
    },
  };
}

export function legacyLoad<T>(loaded: Loaded<T>): Load<T> {
  return Loaded.match<T, Load<T>>(loaded, {
    loading: () => ({ status: "loading" }),
    error: (errors) => {
      const error = errors[0].error;
      if (!(error instanceof RequestFailure)) throw error;
      return { status: "failed", failure: error.failure };
    },
    available: (data) => ({ status: "done", data }),
  });
}

export class RequestFailure extends Error {
  constructor(readonly failure: ApiFailure) {
    super(failure.message);
  }
}
