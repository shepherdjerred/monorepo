/**
 * Browser tRPC wire client for `@shepherdjerred/security`.
 * Speaks plain HTTP JSON against `/api/security/trpc` and parses every input
 * and output through `#shared/contract.ts`.
 */
import type { QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import {
  queryOptions,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
} from "@tanstack/react-query";
import { z } from "zod";
import {
  ActorInputSchema,
  AttackSurfaceMapInputSchema,
  AttackSurfaceMapSchema,
  ConnectPointsInputSchema,
  DeleteFindingInputSchema,
  DeleteLearningInputSchema,
  DeletePointInputSchema,
  DeleteProjectInputSchema,
  DeleteResultSchema,
  DeleteScanInputSchema,
  DeleteSubmoduleInputSchema,
  DisconnectPointsInputSchema,
  FindingDetailSchema,
  FindingSummarySchema,
  GetFindingInputSchema,
  GetPointInputSchema,
  GetProjectInputSchema,
  LearningSummarySchema,
  ListFindingsInputSchema,
  ListLearningsInputSchema,
  ListPointsInputSchema,
  ListScansInputSchema,
  ListSubmodulesInputSchema,
  LogScanInputSchema,
  MarkPointsStaleInputSchema,
  MarkPointsStaleResultSchema,
  PointConnectionSummarySchema,
  ProjectSummarySchema,
  ScanSummarySchema,
  SECURITY_API_PREFIX,
  SecurityPointDetailSchema,
  SecurityPointSummarySchema,
  SubmoduleSummarySchema,
  UpdateFindingInputSchema,
  UpsertFindingInputSchema,
  UpsertLearningInputSchema,
  UpsertPointsInputSchema,
  UpsertProjectInputSchema,
  UpsertSubmoduleInputSchema,
  type ActorInput,
  type ListFindingsInput,
  type ListLearningsInput,
  type ListPointsInput,
  type ListScansInput,
} from "#shared/contract.ts";

const TRPC_PATH = `${SECURITY_API_PREFIX}/trpc`;

const WireEnvelopeSchema = z.union([
  z.object({ result: z.object({ data: z.unknown() }) }),
  z.object({
    error: z.object({
      message: z.string(),
      data: z.looseObject({ code: z.string() }),
    }),
  }),
]);

export class SecurityApiError extends Error {
  override readonly name = "SecurityApiError";

  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function requestTrpc<S extends z.ZodType>(params: {
  readonly method: "GET" | "POST";
  readonly procedure: string;
  readonly payload?: unknown;
  readonly output: S;
  readonly signal?: AbortSignal;
}): Promise<z.output<S>> {
  const baseUrl = `${TRPC_PATH}/${params.procedure}`;
  const isPost = params.method === "POST";
  const url =
    !isPost && params.payload !== undefined
      ? `${baseUrl}?${new URLSearchParams({ input: JSON.stringify(params.payload) }).toString()}`
      : baseUrl;
  const headers: Record<string, string> = isPost
    ? { accept: "application/json", "content-type": "application/json" }
    : { accept: "application/json" };
  const response = await fetch(url, {
    method: params.method,
    headers,
    ...(isPost ? { body: JSON.stringify(params.payload) } : {}),
    ...(params.signal === undefined ? {} : { signal: params.signal }),
  });
  const envelope = WireEnvelopeSchema.parse(await response.json());
  if (response.ok && "result" in envelope) {
    return params.output.parse(envelope.result.data);
  }
  if ("error" in envelope) {
    throw new SecurityApiError(
      envelope.error.message,
      envelope.error.data.code,
      response.status,
    );
  }
  throw new SecurityApiError(
    `Unexpected tRPC status ${String(response.status)}`,
    "INTERNAL_SERVER_ERROR",
    response.status,
  );
}

function clearSecurityAccess(
  client: QueryClient,
  error: SecurityApiError,
  source?: QueryKey,
): QueryOutcome<never> {
  const queryKey = securityKeys.all;
  const unavailable = { kind: "unavailable", error } as const;
  void client.cancelQueries({
    queryKey,
    predicate: (entry) => entry.queryKey !== source,
  });
  client.setQueriesData<QueryOutcome<unknown>>({ queryKey }, unavailable);
  return unavailable;
}

const NOT_FOUND_PATHS: ReadonlySet<string> = new Set([
  "getProject",
  "attackSurfaceMap",
  "getPoint",
  "getFinding",
  "getScan",
]);

async function queryResource<S extends z.ZodType>(
  path: string,
  input: unknown,
  output: S,
  { client, queryKey, signal }: QueryFunctionContext,
): Promise<QueryOutcome<z.output<S>>> {
  try {
    const value = await requestTrpc({
      method: "GET",
      procedure: path,
      payload: input,
      output,
      signal,
    });
    signal.throwIfAborted();
    return { kind: "data", value };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SecurityApiError) {
      if (error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN") {
        return clearSecurityAccess(client, error, queryKey);
      }
      if (NOT_FOUND_PATHS.has(path) && error.code === "NOT_FOUND") {
        return { kind: "unavailable", error };
      }
    }
    throw error;
  }
}

const MUTATIONS = {
  upsertProject: {
    input: UpsertProjectInputSchema,
    output: ProjectSummarySchema,
  },
  deleteProject: {
    input: DeleteProjectInputSchema,
    output: DeleteResultSchema,
  },
  upsertSubmodule: {
    input: UpsertSubmoduleInputSchema,
    output: SubmoduleSummarySchema,
  },
  deleteSubmodule: {
    input: DeleteSubmoduleInputSchema,
    output: DeleteResultSchema,
  },
  upsertPoints: {
    input: UpsertPointsInputSchema,
    output: SecurityPointSummarySchema.array(),
  },
  markPointsStale: {
    input: MarkPointsStaleInputSchema,
    output: MarkPointsStaleResultSchema,
  },
  deletePoint: {
    input: DeletePointInputSchema,
    output: DeleteResultSchema,
  },
  connectPoints: {
    input: ConnectPointsInputSchema,
    output: PointConnectionSummarySchema,
  },
  disconnectPoints: {
    input: DisconnectPointsInputSchema,
    output: DeleteResultSchema,
  },
  upsertFinding: {
    input: UpsertFindingInputSchema,
    output: FindingDetailSchema,
  },
  updateFinding: {
    input: UpdateFindingInputSchema,
    output: FindingDetailSchema,
  },
  deleteFinding: {
    input: DeleteFindingInputSchema,
    output: DeleteResultSchema,
  },
  logScan: {
    input: LogScanInputSchema,
    output: ScanSummarySchema,
  },
  deleteScan: {
    input: DeleteScanInputSchema,
    output: DeleteResultSchema,
  },
  upsertLearning: {
    input: UpsertLearningInputSchema,
    output: LearningSummarySchema,
  },
  deleteLearning: {
    input: DeleteLearningInputSchema,
    output: DeleteResultSchema,
  },
} as const;

type Mutations = typeof MUTATIONS;
export type SecurityMutation = keyof Mutations;
export type SecurityMutationInput<K extends SecurityMutation> = z.input<
  Mutations[K]["input"]
>;
export type SecurityMutationOutput<K extends SecurityMutation> = z.output<
  Mutations[K]["output"]
>;

function mut<I extends z.ZodType, O extends z.ZodType>(
  procedure: SecurityMutation,
  schemas: { readonly input: I; readonly output: O },
): (input: z.input<I>) => Promise<z.output<O>> {
  return (input) =>
    requestTrpc({
      method: "POST",
      procedure,
      payload: schemas.input.parse(input),
      output: schemas.output,
    });
}

const COMMANDS: {
  readonly [K in SecurityMutation]: (
    input: SecurityMutationInput<K>,
  ) => Promise<SecurityMutationOutput<K>>;
} = {
  upsertProject: mut("upsertProject", MUTATIONS.upsertProject),
  deleteProject: mut("deleteProject", MUTATIONS.deleteProject),
  upsertSubmodule: mut("upsertSubmodule", MUTATIONS.upsertSubmodule),
  deleteSubmodule: mut("deleteSubmodule", MUTATIONS.deleteSubmodule),
  upsertPoints: mut("upsertPoints", MUTATIONS.upsertPoints),
  markPointsStale: mut("markPointsStale", MUTATIONS.markPointsStale),
  deletePoint: mut("deletePoint", MUTATIONS.deletePoint),
  connectPoints: mut("connectPoints", MUTATIONS.connectPoints),
  disconnectPoints: mut("disconnectPoints", MUTATIONS.disconnectPoints),
  upsertFinding: mut("upsertFinding", MUTATIONS.upsertFinding),
  updateFinding: mut("updateFinding", MUTATIONS.updateFinding),
  deleteFinding: mut("deleteFinding", MUTATIONS.deleteFinding),
  logScan: mut("logScan", MUTATIONS.logScan),
  deleteScan: mut("deleteScan", MUTATIONS.deleteScan),
  upsertLearning: mut("upsertLearning", MUTATIONS.upsertLearning),
  deleteLearning: mut("deleteLearning", MUTATIONS.deleteLearning),
};

export async function mutateSecurity<K extends SecurityMutation>(
  name: K,
  input: SecurityMutationInput<K>,
): Promise<SecurityMutationOutput<K>> {
  return COMMANDS[name](input);
}

export async function runSecurityMutation<K extends SecurityMutation>(
  client: QueryClient,
  name: K,
  input: SecurityMutationInput<K>,
): Promise<SecurityMutationOutput<K>> {
  const result = await client
    .getMutationCache()
    .build(client, {
      mutationKey: [...securityKeys.all, name],
      mutationFn: (variables: SecurityMutationInput<K>) =>
        mutateSecurity(name, variables),
      onError: (error) => {
        if (
          error instanceof SecurityApiError &&
          error.code === "UNAUTHORIZED"
        ) {
          clearSecurityAccess(client, error);
        }
      },
    })
    .execute(input);
  void client.invalidateQueries({ queryKey: securityKeys.all });
  return result;
}

export const BROWSER_ACTOR: ActorInput = {
  key: "human:browser",
  kind: "human",
  name: "Hub browser",
};

export function actingActor(viewer: ActorInput | null | undefined): ActorInput {
  return viewer ?? BROWSER_ACTOR;
}

export const securityKeys = {
  all: ["security"] as const,
  viewer: () => [...securityKeys.all, "viewer"] as const,
  projects: () => [...securityKeys.all, "projects"] as const,
  project: (slug: string) => [...securityKeys.all, "project", slug] as const,
  submodules: (projectSlug: string) =>
    [...securityKeys.all, "submodules", projectSlug] as const,
  surface: (projectSlug: string) =>
    [...securityKeys.all, "surface", projectSlug] as const,
  points: (input: ListPointsInput) =>
    [...securityKeys.all, "points", input] as const,
  point: (id: string) => [...securityKeys.all, "point", id] as const,
  findings: (input: ListFindingsInput) =>
    [...securityKeys.all, "findings", input] as const,
  finding: (ref: string) => [...securityKeys.all, "finding", ref] as const,
  scans: (input: ListScansInput) =>
    [...securityKeys.all, "scans", input] as const,
  learnings: (input: ListLearningsInput) =>
    [...securityKeys.all, "learnings", input] as const,
};

function securityQueryOptions<K extends QueryKey, S extends z.ZodType>(
  queryKey: K,
  procedure: string,
  input: unknown,
  output: S,
) {
  return queryOptions({
    queryKey,
    queryFn: (context) => queryResource(procedure, input, output, context),
  });
}

export function viewerQuery() {
  return queryOptions({
    ...securityQueryOptions(
      securityKeys.viewer(),
      "viewer",
      undefined,
      ActorInputSchema.nullable(),
    ),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function projectsQuery() {
  return securityQueryOptions(
    securityKeys.projects(),
    "listProjects",
    undefined,
    ProjectSummarySchema.array(),
  );
}

export function projectQuery(slug: string) {
  return securityQueryOptions(
    securityKeys.project(slug),
    "getProject",
    GetProjectInputSchema.parse({ slug }),
    ProjectSummarySchema,
  );
}

export function submodulesQuery(projectSlug: string) {
  return securityQueryOptions(
    securityKeys.submodules(projectSlug),
    "listSubmodules",
    ListSubmodulesInputSchema.parse({ projectSlug }),
    SubmoduleSummarySchema.array(),
  );
}

export function attackSurfaceMapQuery(projectSlug: string) {
  return securityQueryOptions(
    securityKeys.surface(projectSlug),
    "attackSurfaceMap",
    AttackSurfaceMapInputSchema.parse({ projectSlug }),
    AttackSurfaceMapSchema,
  );
}

export function pointsQuery(input: ListPointsInput) {
  return securityQueryOptions(
    securityKeys.points(input),
    "listPoints",
    ListPointsInputSchema.parse(input),
    SecurityPointSummarySchema.array(),
  );
}

export function pointDetailQuery(id: string) {
  return securityQueryOptions(
    securityKeys.point(id),
    "getPoint",
    GetPointInputSchema.parse({ id }),
    SecurityPointDetailSchema,
  );
}

export function findingsQuery(input: ListFindingsInput) {
  return securityQueryOptions(
    securityKeys.findings(input),
    "listFindings",
    ListFindingsInputSchema.parse(input),
    FindingSummarySchema.array(),
  );
}

export function findingDetailQuery(ref: string) {
  return securityQueryOptions(
    securityKeys.finding(ref),
    "getFinding",
    GetFindingInputSchema.parse({ ref }),
    FindingDetailSchema,
  );
}

export function scansQuery(input: ListScansInput) {
  return securityQueryOptions(
    securityKeys.scans(input),
    "listScans",
    ListScansInputSchema.parse(input),
    ScanSummarySchema.array(),
  );
}

export function learningsQuery(input: ListLearningsInput) {
  return securityQueryOptions(
    securityKeys.learnings(input),
    "listLearnings",
    ListLearningsInputSchema.parse(input),
    LearningSummarySchema.array(),
  );
}

export async function fetchProjectsForSearch(signal: AbortSignal) {
  return requestTrpc({
    method: "GET",
    procedure: "listProjects",
    output: ProjectSummarySchema.array(),
    signal,
  });
}

export async function fetchFindingsForSearch(signal: AbortSignal) {
  return requestTrpc({
    method: "GET",
    procedure: "listFindings",
    payload: ListFindingsInputSchema.parse({ limit: 200 }),
    output: FindingSummarySchema.array(),
    signal,
  });
}
