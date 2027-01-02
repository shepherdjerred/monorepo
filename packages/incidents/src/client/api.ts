/**
 * The browser's incidents client: tRPC's HTTP wire format (no transformer,
 * no batching) spoken with `fetch`, every input and output parsed with the
 * shared contract. The pages never import the router type, so the client
 * layer depends on `shared` alone.
 */
import type { QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import {
  queryOptions,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";
import type { z } from "zod";
import {
  ActorInputSchema,
  AddLinkInputSchema,
  ChangeStatusInputSchema,
  DeclareIncidentInputSchema,
  HandoffInputSchema,
  IncidentDetailSchema,
  IncidentErrorDataSchema,
  IncidentRefInputSchema,
  IncidentSummarySchema,
  INCIDENTS_API_PREFIX,
  JoinInputSchema,
  ListIncidentsInputSchema,
  PostUpdateInputSchema,
  ReopenInputSchema,
  ResolveInputSchema,
  TakeCommandInputSchema,
  TakeCommandResultSchema,
  type ActorInput,
  type ListIncidentsInput,
} from "#shared/contract.ts";
import {
  BacklinksResultSchema,
  MentionsInputSchema,
} from "#shared/mentions-contract.ts";
import { TrpcErrorSchema, TrpcResultSchema } from "#shared/trpc-wire.ts";

const TRPC_PATH = `${INCIDENTS_API_PREFIX}/trpc`;

export type IncidentConflict = z.output<
  typeof IncidentErrorDataSchema
>["incident"];

/** A refused query or command, with the tRPC code and any conflict payload. */
export class IncidentsApiError extends Error {
  override readonly name = "IncidentsApiError";

  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly conflict: IncidentConflict | null,
  ) {
    super(message);
  }
}

async function settle<S extends z.ZodType>(
  response: Response,
  output: S,
): Promise<z.output<S>> {
  const body: unknown = await response.json();
  if (response.ok)
    return output.parse(TrpcResultSchema.parse(body).result.data);
  const { error } = TrpcErrorSchema.parse(body);
  // A CONFLICT that carries a payload must match the contract; a mismatch is
  // a broken producer, so it throws instead of degrading to a plain message.
  const conflict =
    error.data.incident === undefined
      ? null
      : IncidentErrorDataSchema.parse(error.data).incident;
  throw new IncidentsApiError(
    error.message,
    error.data.code,
    response.status,
    conflict,
  );
}

async function query<S extends z.ZodType>(
  path: string,
  input: unknown,
  output: S,
  signal?: AbortSignal,
): Promise<z.output<S>> {
  const search =
    input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await fetch(`${TRPC_PATH}/${path}${search}`, {
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  return settle(response, output);
}

function clearIncidentAccess(
  client: QueryClient,
  error: IncidentsApiError,
  source?: QueryKey,
): QueryOutcome<never> {
  const queryKey = incidentsKeys.all;
  const unavailable = { kind: "unavailable", error } as const;
  // Cancel first: a cancelled answer must not restore its pre-request cache.
  void client.cancelQueries({
    queryKey,
    predicate: (entry) => entry.queryKey !== source,
  });
  client.setQueriesData<QueryOutcome<unknown>>({ queryKey }, unavailable);
  return unavailable;
}

async function queryResource<S extends z.ZodType>(
  path: "viewer" | "list" | "byRef" | "mentions",
  input: unknown,
  output: S,
  { client, queryKey, signal }: QueryFunctionContext,
): Promise<QueryOutcome<z.output<S>>> {
  try {
    const value = await query(path, input, output, signal);
    signal.throwIfAborted();
    return { kind: "data", value };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof IncidentsApiError) {
      if (error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN") {
        return clearIncidentAccess(client, error, queryKey);
      }
      if (path === "byRef" && error.code === "NOT_FOUND") {
        return { kind: "unavailable", error };
      }
    }
    throw error;
  }
}

const MUTATIONS = {
  declare: { input: DeclareIncidentInputSchema, output: IncidentDetailSchema },
  postUpdate: { input: PostUpdateInputSchema, output: IncidentDetailSchema },
  changeStatus: {
    input: ChangeStatusInputSchema,
    output: IncidentDetailSchema,
  },
  addLink: { input: AddLinkInputSchema, output: IncidentDetailSchema },
  join: { input: JoinInputSchema, output: IncidentDetailSchema },
  take: { input: TakeCommandInputSchema, output: TakeCommandResultSchema },
  handoff: { input: HandoffInputSchema, output: IncidentDetailSchema },
  resolve: { input: ResolveInputSchema, output: IncidentDetailSchema },
  reopen: { input: ReopenInputSchema, output: IncidentDetailSchema },
} as const;

type Mutations = typeof MUTATIONS;
export type IncidentMutation = keyof Mutations;
export type MutationInput<K extends IncidentMutation> = z.input<
  Mutations[K]["input"]
>;
export type MutationOutput<K extends IncidentMutation> = z.output<
  Mutations[K]["output"]
>;

function post<I extends z.ZodType, O extends z.ZodType>(
  name: IncidentMutation,
  spec: { readonly input: I; readonly output: O },
): (input: z.input<I>) => Promise<z.output<O>> {
  return async (input) => {
    // Validated here first, so a bad form never reaches the wire.
    const response = await fetch(`${TRPC_PATH}/${name}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(spec.input.parse(input)),
      signal: AbortSignal.timeout(30_000),
    });
    return settle(response, spec.output);
  };
}

const COMMANDS: {
  readonly [K in IncidentMutation]: (
    input: MutationInput<K>,
  ) => Promise<MutationOutput<K>>;
} = {
  declare: post("declare", MUTATIONS.declare),
  postUpdate: post("postUpdate", MUTATIONS.postUpdate),
  changeStatus: post("changeStatus", MUTATIONS.changeStatus),
  addLink: post("addLink", MUTATIONS.addLink),
  join: post("join", MUTATIONS.join),
  take: post("take", MUTATIONS.take),
  handoff: post("handoff", MUTATIONS.handoff),
  resolve: post("resolve", MUTATIONS.resolve),
  reopen: post("reopen", MUTATIONS.reopen),
};

/** Run one command against `/api/incidents/trpc`. */
export async function mutateIncident<K extends IncidentMutation>(
  name: K,
  input: MutationInput<K>,
): Promise<MutationOutput<K>> {
  return COMMANDS[name](input);
}

/** Execute the typed command through Query's mutation cache. */
export function runIncidentMutation<K extends IncidentMutation>(
  client: QueryClient,
  name: K,
  input: MutationInput<K>,
): Promise<MutationOutput<K>> {
  return client
    .getMutationCache()
    .build(client, {
      mutationKey: [...incidentsKeys.all, name],
      mutationFn: (variables: MutationInput<K>) =>
        mutateIncident(name, variables),
      onError: (error) => {
        // FORBIDDEN also represents a refused domain transition on commands.
        if (
          error instanceof IncidentsApiError &&
          error.code === "UNAUTHORIZED"
        ) {
          clearIncidentAccess(client, error);
        }
      },
    })
    .execute(input);
}

/**
 * Who the browser acts as when Hub's ingress names no Tailscale user (local
 * and fixture runs). With a Tailscale identity the server replaces any human
 * actor with `human:<login>`, so sending the viewer itself is equivalent.
 */
export const BROWSER_ACTOR: ActorInput = {
  key: "human:browser",
  kind: "human",
  name: "Hub browser",
};

export function actingActor(viewer: ActorInput | null): ActorInput {
  return viewer ?? BROWSER_ACTOR;
}

export const incidentsKeys = {
  all: ["incidents"] as const,
  viewer: () => [...incidentsKeys.all, "viewer"] as const,
  lists: () => [...incidentsKeys.all, "list"] as const,
  list: (input: ListIncidentsInput) =>
    [...incidentsKeys.lists(), input] as const,
  detail: (ref: string) => [...incidentsKeys.all, "detail", ref] as const,
  mentions: (ref: string) => [...incidentsKeys.all, "mentions", ref] as const,
};

export function viewerQuery() {
  return queryOptions({
    queryKey: incidentsKeys.viewer(),
    queryFn: (context) =>
      queryResource("viewer", undefined, ActorInputSchema.nullable(), context),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function incidentListQuery(input: ListIncidentsInput) {
  return queryOptions({
    queryKey: incidentsKeys.list(input),
    queryFn: (context) =>
      queryResource(
        "list",
        ListIncidentsInputSchema.parse(input),
        IncidentSummarySchema.array(),
        context,
      ),
  });
}

export function incidentDetailQuery(ref: string) {
  return queryOptions({
    queryKey: incidentsKeys.detail(ref),
    queryFn: (context) =>
      queryResource(
        "byRef",
        IncidentRefInputSchema.parse({ ref }),
        IncidentDetailSchema,
        context,
      ),
  });
}

export function incidentMentionsQuery(ref: string) {
  return queryOptions({
    queryKey: incidentsKeys.mentions(ref),
    queryFn: (context) =>
      queryResource(
        "mentions",
        MentionsInputSchema.parse({ ref }),
        BacklinksResultSchema,
        context,
      ),
  });
}

/** Search for the command palette: every incident, newest first. */
export async function fetchIncidentsForSearch(signal: AbortSignal) {
  return query(
    "list",
    ListIncidentsInputSchema.parse({ state: "all", limit: 200 }),
    IncidentSummarySchema.array(),
    signal,
  );
}
