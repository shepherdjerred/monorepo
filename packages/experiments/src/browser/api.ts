import {
  queryOptions,
  useMutation,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import { TRPCClientError } from "@trpc/client";
import { useRef } from "react";
import { z } from "zod";

import {
  AmendExperimentSchema,
  CreateExperimentSchema,
  DiscardExperimentSchema,
  EditExperimentSchema,
  EvidenceExperimentSchema,
  HandoffExperimentSchema,
  LinkExperimentSchema,
  ReviewExperimentSchema,
  StartExperimentSchema,
  type Experiment,
} from "@shepherdjerred/experiments/contract";
import { experimentsApi, type ExperimentsApi } from "./client.ts";

export type ExperimentView =
  | "all"
  | "due"
  | "running"
  | "drafts"
  | "decided"
  | "discarded";

export type ExperimentAction =
  | "start"
  | "discard"
  | "amend"
  | "link"
  | "evidence"
  | "handoff"
  | "review";

/**
 * One write: the form's fields without the request ID, which the mutation
 * keeps stable across retries of the same attempt.
 */
type Mutation =
  | { readonly kind: "create"; readonly body: object }
  | {
      readonly kind: "edit" | ExperimentAction;
      readonly id: string;
      readonly body: object;
    };

/** The experiments API of a page, on the query client the page runs in. */
export function useExperimentsApi(api: string): ExperimentsApi {
  return experimentsApi(useQueryClient(), api);
}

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

const IssuesSchema = z
  .array(
    z.object({
      path: z.array(z.union([z.string(), z.number(), z.symbol()])),
      message: z.string(),
    }),
  )
  .min(1);

/** `field: message` for the first rejected field, as the form shows it. */
function issueMessage(issues: z.infer<typeof IssuesSchema>): string {
  const [issue] = issues;
  const field = issue?.path
    .filter((part) => part !== "input")
    .map(String)
    .join(".");
  const message = issue?.message ?? "Invalid value";
  return field === undefined || field === "" ? message : `${field}: ${message}`;
}

function parseIssues(text: string): z.infer<typeof IssuesSchema> | undefined {
  try {
    const issues = IssuesSchema.safeParse(JSON.parse(text));
    return issues.success ? issues.data : undefined;
  } catch {
    return undefined;
  }
}

const HttpStatusSchema = z.object({ httpStatus: z.number() });
const ResponseStatusSchema = z.object({
  response: z.object({ status: z.number() }),
});

/** What a failed call means to the page, in the status vocabulary it knows. */
function requestError(error: unknown): ExperimentRequestError {
  if (!(error instanceof TRPCClientError)) throw error;
  const data: unknown = error.data;
  const httpStatus = HttpStatusSchema.safeParse(data).data?.httpStatus;
  if (httpStatus !== undefined) {
    const issues = parseIssues(error.message);
    return new ExperimentRequestError(
      issues === undefined ? error.message : issueMessage(issues),
      httpStatus,
    );
  }
  // Not a tRPC answer: a proxy's error body, or no answer at all.
  const answered = ResponseStatusSchema.safeParse(error.meta).data;
  return answered === undefined
    ? new ExperimentRequestError("Could not reach Experiments. Try again.", 503)
    : new ExperimentRequestError(
        "Experiments is unavailable.",
        answered.response.status,
      );
}

async function call<Value>(
  operation: () => Promise<Value>,
  signal?: AbortSignal,
): Promise<Value> {
  try {
    return await operation();
  } catch (error) {
    if (signal?.aborted === true) throw error;
    throw requestError(error);
  }
}

type ExperimentReadContext = {
  readonly client: QueryClient;
  readonly api: string;
  readonly queryKey: QueryKey;
  readonly signal: AbortSignal;
};

async function readExperimentData<Value>(
  { client, api, queryKey, signal }: ExperimentReadContext,
  read: () => Promise<Value>,
  missingMeansUnavailable = false,
): Promise<QueryOutcome<Value>> {
  const access = accessFor(client, api);
  try {
    const value = await call(read, signal);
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

/**
 * Query keys start with the endpoint, so a refused operator clears every read
 * of that endpoint and no other, and continue with tRPC's own key for the
 * procedure and input.
 */
export function experimentListQuery(
  { api, client, trpc }: ExperimentsApi,
  view: ExperimentView,
  search: string,
) {
  const input = { view, ...(search === "" ? {} : { q: search }) };
  return queryOptions({
    queryKey: [
      "experiments",
      api,
      ...trpc.experiments.list.queryKey(input),
    ] as const,
    queryFn: (context) =>
      readExperimentData({ ...context, api }, () =>
        client.experiments.list.query(input, { signal: context.signal }),
      ),
    retry: false,
  });
}

function detailKey({ api, trpc }: ExperimentsApi, id: string) {
  return [
    "experiments",
    api,
    ...trpc.experiments.find.queryKey({ id }),
  ] as const;
}

export function experimentDetailQuery(experiments: ExperimentsApi, id: string) {
  const { api, client } = experiments;
  return queryOptions({
    queryKey: detailKey(experiments, id),
    queryFn: (context) =>
      readExperimentData(
        { ...context, api },
        () => client.experiments.find.query({ id }, { signal: context.signal }),
        true,
      ),
    retry: false,
  });
}

function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new ExperimentRequestError(issueMessage(parsed.error.issues), 400);
}

function send(
  { client }: ExperimentsApi,
  mutation: Mutation,
  requestId: string,
): Promise<Experiment> {
  const input = { ...mutation.body, requestId };
  if (mutation.kind === "create") {
    return client.experiments.create.mutate(
      parseInput(CreateExperimentSchema, input),
    );
  }
  const { id } = mutation;
  switch (mutation.kind) {
    case "edit": {
      return client.experiments.edit.mutate({
        id,
        input: parseInput(EditExperimentSchema, input),
      });
    }
    case "start": {
      return client.experiments.start.mutate({
        id,
        input: parseInput(StartExperimentSchema, input),
      });
    }
    case "discard": {
      return client.experiments.discard.mutate({
        id,
        input: parseInput(DiscardExperimentSchema, input),
      });
    }
    case "amend": {
      return client.experiments.amend.mutate({
        id,
        input: parseInput(AmendExperimentSchema, input),
      });
    }
    case "link": {
      return client.experiments.link.mutate({
        id,
        input: parseInput(LinkExperimentSchema, input),
      });
    }
    case "evidence": {
      return client.experiments.evidence.mutate({
        id,
        input: parseInput(EvidenceExperimentSchema, input),
      });
    }
    case "handoff": {
      return client.experiments.handoff.mutate({
        id,
        input: parseInput(HandoffExperimentSchema, input),
      });
    }
    case "review": {
      return client.experiments.review.mutate({
        id,
        input: parseInput(ReviewExperimentSchema, input),
      });
    }
  }
}

export function useExperimentMutation(api: string) {
  const experiments = useExperimentsApi(api);
  const queryClient = useQueryClient();
  const access = accessFor(queryClient, api);
  const attempt = useRef<{ key: string; requestId: string } | undefined>(
    undefined,
  );
  return useMutation({
    onMutate: () => access.generation,
    mutationFn: async (mutation: Mutation) => {
      if (access.denial !== undefined) throw access.denial;
      const generation = access.generation;
      const key = JSON.stringify(mutation);
      if (attempt.current?.key !== key) {
        attempt.current = { key, requestId: crypto.randomUUID() };
      }
      const { requestId } = attempt.current;
      try {
        const record = await call(() => send(experiments, mutation, requestId));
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
    onSuccess: (record, variables, generation) => {
      attempt.current = undefined;
      if (generation !== access.generation) return;
      const refs = new Set([record.id]);
      if (record.identifier !== undefined) refs.add(record.identifier);
      if ("id" in variables) refs.add(variables.id);
      for (const ref of refs) {
        queryClient.setQueryData<QueryOutcome<Experiment>>(
          detailKey(experiments, ref),
          (latest) =>
            latest?.kind === "data" && latest.value.revision > record.revision
              ? latest
              : { kind: "data", value: record },
        );
      }
      void queryClient.invalidateQueries({
        queryKey: [
          "experiments",
          api,
          ...experiments.trpc.experiments.list.pathKey(),
        ],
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
