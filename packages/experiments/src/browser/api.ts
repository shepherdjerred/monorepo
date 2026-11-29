import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import { useRef } from "react";
import type { z } from "zod";

import {
  ExperimentErrorSchema,
  ExperimentListSchema,
  ExperimentSchema,
  type Experiment,
} from "@shepherdjerred/experiments/contract";

export type ExperimentView = "all" | "due" | "running" | "drafts" | "decided";

type Mutation = {
  readonly path?: string;
  readonly method: "POST" | "PATCH";
  readonly body: object;
};

export class ExperimentRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type OperatorAccess = {
  generation: number;
  denial: ExperimentRequestError | undefined;
};

const operatorAccess = new WeakMap<QueryClient, Map<string, OperatorAccess>>();

function accessFor(client: QueryClient, api: string): OperatorAccess {
  let endpoints = operatorAccess.get(client);
  if (endpoints === undefined) {
    endpoints = new Map();
    operatorAccess.set(client, endpoints);
  }
  let access = endpoints.get(api);
  if (access === undefined) {
    access = { generation: 0, denial: undefined };
    endpoints.set(api, access);
  }
  return access;
}

function operatorDenial(error: unknown): ExperimentRequestError | undefined {
  return error instanceof ExperimentRequestError &&
    (error.status === 401 || error.status === 403)
    ? error
    : undefined;
}

function revokeAccess(
  client: QueryClient,
  api: string,
  error: ExperimentRequestError,
  source?: QueryKey,
): QueryOutcome<never> {
  const access = accessFor(client, api);
  access.generation += 1;
  access.denial = error;
  const queryKey = ["experiments", api];
  const outcome = { kind: "unavailable", error } as const;
  // TanStack Query cancels synchronously. Cancel first so reverting a sibling
  // request cannot restore its previous authorized data after the cache write.
  void client.cancelQueries({
    queryKey,
    predicate: (query) => query.queryKey !== source,
  });
  client.setQueriesData<QueryOutcome<unknown>>({ queryKey }, outcome);
  return outcome;
}

async function request<Schema extends z.ZodType>(
  url: string,
  schema: Schema,
  options: RequestInit,
): Promise<z.output<Schema>> {
  const response = await fetch(url, options).catch((error: unknown) => {
    if (options.signal?.aborted === true) throw error;
    throw new ExperimentRequestError(
      "Could not reach Experiments. Try again.",
      503,
    );
  });
  if (!response.ok) {
    const parsed = ExperimentErrorSchema.safeParse(
      await response.json().catch(() => null),
    );
    const message = parsed.success
      ? parsed.data.error
      : "Experiments is unavailable.";
    throw new ExperimentRequestError(message, response.status);
  }
  return schema.parse(await response.json());
}

type ExperimentReadContext = {
  readonly client: QueryClient;
  readonly queryKey: readonly ["experiments", string, ...string[]];
  readonly signal: AbortSignal;
};

async function readExperimentData<Schema extends z.ZodType>(
  { client, queryKey, signal }: ExperimentReadContext,
  url: string,
  schema: Schema,
  missingMeansUnavailable = false,
): Promise<QueryOutcome<z.output<Schema>>> {
  const [, api] = queryKey;
  const access = accessFor(client, api);
  try {
    const value = await request(url, schema, { signal });
    signal.throwIfAborted();
    access.denial = undefined;
    return { kind: "data", value };
  } catch (error) {
    signal.throwIfAborted();
    const denial = operatorDenial(error);
    if (denial !== undefined) {
      return revokeAccess(client, api, denial, queryKey);
    }
    if (
      missingMeansUnavailable &&
      error instanceof ExperimentRequestError &&
      error.status === 404
    ) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

export function experimentListQuery(
  api: string,
  view: ExperimentView,
  search: string,
) {
  const query = new URLSearchParams({ view });
  if (search !== "") query.set("q", search);
  return queryOptions({
    queryKey: ["experiments", api, "list", view, search] as const,
    queryFn: (context) =>
      readExperimentData(
        context,
        `${api}?${query.toString()}`,
        ExperimentListSchema,
      ),
    retry: false,
  });
}

function detailKey(api: string, id: string) {
  return ["experiments", api, "detail", id] as const;
}

export function experimentDetailQuery(api: string, id: string) {
  return queryOptions({
    queryKey: detailKey(api, id),
    queryFn: (context) =>
      readExperimentData(
        context,
        `${api}/${encodeURIComponent(id)}`,
        ExperimentSchema,
        true,
      ),
    retry: false,
  });
}

export function useExperimentMutation(api: string) {
  const queryClient = useQueryClient();
  const access = accessFor(queryClient, api);
  const attempt = useRef<{ key: string; requestId: string } | undefined>(
    undefined,
  );
  return useMutation({
    onMutate: () => access.generation,
    mutationFn: async ({ path = "", method, body }: Mutation) => {
      if (access.denial !== undefined) throw access.denial;
      const generation = access.generation;
      const key = JSON.stringify([path, method, body]);
      if (attempt.current?.key !== key) {
        attempt.current = { key, requestId: crypto.randomUUID() };
      }
      try {
        const record = await request(api + path, ExperimentSchema, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...body,
            requestId: attempt.current.requestId,
          }),
        });
        if (generation !== access.generation) {
          throw new Error("Experiment access changed. Try again.");
        }
        return record;
      } catch (error) {
        const denial = operatorDenial(error);
        if (denial !== undefined && generation === access.generation) {
          revokeAccess(queryClient, api, denial);
        }
        throw error;
      }
    },
    onSuccess: (record, _variables, generation) => {
      attempt.current = undefined;
      if (generation !== access.generation) return;
      queryClient.setQueryData<QueryOutcome<Experiment>>(
        detailKey(api, record.id),
        (latest) =>
          latest?.kind === "data" && latest.value.revision > record.revision
            ? latest
            : { kind: "data", value: record },
      );
      void queryClient.invalidateQueries({
        queryKey: ["experiments", api, "list"],
      });
    },
    onError: (error, _variables, generation) => {
      if (
        generation === access.generation &&
        error instanceof ExperimentRequestError &&
        error.status === 409
      ) {
        void queryClient.invalidateQueries({ queryKey: ["experiments", api] });
      }
    },
  });
}
