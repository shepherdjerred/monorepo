/**
 * Typed client for Hub's security module (`/api/security`). Every response
 * is parsed with `@shepherdjerred/security/contract` so a drifted server
 * fails loudly at the boundary.
 */
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";
import {
  ActorInputSchema,
  AttackSurfaceMapSchema,
  DeleteResultSchema,
  FindingDetailSchema,
  FindingSummarySchema,
  LearningSummarySchema,
  MarkPointsStaleResultSchema,
  PointConnectionSummarySchema,
  ProjectSummarySchema,
  SECURITY_API_PREFIX,
  ScanSummarySchema,
  SecurityPointDetailSchema,
  SecurityPointSummarySchema,
  SubmoduleSummarySchema,
  type ActorInput,
  type AttackSurfaceMap,
  type ConnectPointsInput,
  type DeleteResult,
  type FindingDetail,
  type FindingSummary,
  type LearningSummary,
  type ListFindingsInput,
  type ListLearningsInput,
  type ListPointsInput,
  type ListScansInput,
  type LogScanInput,
  type MarkPointsStaleInput,
  type MarkPointsStaleResult,
  type PointConnectionSummary,
  type ProjectSummary,
  type ScanSummary,
  type SecurityPointDetail,
  type SecurityPointSummary,
  type SubmoduleSummary,
  type UpdateFindingInput,
  type UpsertFindingInput,
  type UpsertLearningInput,
  type UpsertPointsInput,
  type UpsertProjectInput,
  type UpsertSubmoduleInput,
} from "@shepherdjerred/security/contract";
import type { SecurityRouter } from "@shepherdjerred/security/router";
import type { ActorEnvelope } from "@shepherdjerred/tracker/contract";
import { hubBaseUrl } from "#lib/incidents/client.ts";
import { timedFetch } from "#lib/trpc-link.ts";

function trpcClient(baseUrl: string, timeoutMs: number) {
  return createTRPCClient({
    router: routerType<SecurityRouter>(),
    links: [
      httpLink({
        url: `${hubBaseUrl(baseUrl)}${SECURITY_API_PREFIX}/trpc`,
        fetch: timedFetch(timeoutMs),
      }),
    ],
  });
}

async function parseWire<T>(
  schema: z.ZodType<T>,
  pending: Promise<unknown>,
): Promise<T> {
  return schema.parse(await pending);
}

/** The security procedures toolkit uses, with contract-parsed responses. */
export type SecurityApi = {
  // Projects
  readonly listProjects: () => Promise<ProjectSummary[]>;
  readonly getProject: (slug: string) => Promise<ProjectSummary>;
  readonly upsertProject: (
    input: UpsertProjectInput,
  ) => Promise<ProjectSummary>;
  readonly deleteProject: (input: {
    actor: ActorInput;
    slug: string;
  }) => Promise<DeleteResult>;

  // Submodules
  readonly listSubmodules: (projectSlug: string) => Promise<SubmoduleSummary[]>;
  readonly upsertSubmodule: (
    input: UpsertSubmoduleInput,
  ) => Promise<SubmoduleSummary>;
  readonly deleteSubmodule: (input: {
    actor: ActorInput;
    projectSlug: string;
    slug: string;
  }) => Promise<DeleteResult>;

  // Points & connections
  readonly listPoints: (
    input: ListPointsInput,
  ) => Promise<SecurityPointSummary[]>;
  readonly getPoint: (id: string) => Promise<SecurityPointDetail>;
  readonly upsertPoints: (
    input: UpsertPointsInput,
  ) => Promise<SecurityPointSummary[]>;
  readonly markPointsStale: (
    input: MarkPointsStaleInput,
  ) => Promise<MarkPointsStaleResult>;
  readonly deletePoint: (input: {
    actor: ActorInput;
    id: string;
  }) => Promise<DeleteResult>;
  readonly connectPoints: (
    input: ConnectPointsInput,
  ) => Promise<PointConnectionSummary>;
  readonly disconnectPoints: (input: {
    actor: ActorInput;
    id: string;
  }) => Promise<DeleteResult>;

  // Findings
  readonly listFindings: (
    input?: ListFindingsInput,
  ) => Promise<FindingSummary[]>;
  readonly getFinding: (ref: string) => Promise<FindingDetail>;
  readonly upsertFinding: (input: UpsertFindingInput) => Promise<FindingDetail>;
  readonly updateFinding: (input: UpdateFindingInput) => Promise<FindingDetail>;
  readonly deleteFinding: (input: {
    actor: ActorInput;
    ref: string;
  }) => Promise<DeleteResult>;

  // Scans
  readonly listScans: (input: ListScansInput) => Promise<ScanSummary[]>;
  readonly getScan: (id: string) => Promise<ScanSummary>;
  readonly logScan: (input: LogScanInput) => Promise<ScanSummary>;
  readonly deleteScan: (input: {
    actor: ActorInput;
    id: string;
  }) => Promise<DeleteResult>;

  // Learnings
  readonly listLearnings: (
    input: ListLearningsInput,
  ) => Promise<LearningSummary[]>;
  readonly upsertLearning: (
    input: UpsertLearningInput,
  ) => Promise<LearningSummary>;
  readonly deleteLearning: (input: {
    actor: ActorInput;
    id: string;
  }) => Promise<DeleteResult>;

  // Attack surface map
  readonly attackSurfaceMap: (projectSlug: string) => Promise<AttackSurfaceMap>;
};

export function securityApi(baseUrl: string, timeoutMs = 30_000): SecurityApi {
  const client = trpcClient(baseUrl, timeoutMs);
  return {
    listProjects: () =>
      parseWire(ProjectSummarySchema.array(), client.listProjects.query()),
    getProject: (slug) =>
      parseWire(ProjectSummarySchema, client.getProject.query({ slug })),
    upsertProject: (input) =>
      parseWire(ProjectSummarySchema, client.upsertProject.mutate(input)),
    deleteProject: (input) =>
      parseWire(DeleteResultSchema, client.deleteProject.mutate(input)),

    listSubmodules: (projectSlug) =>
      parseWire(
        SubmoduleSummarySchema.array(),
        client.listSubmodules.query({ projectSlug }),
      ),
    upsertSubmodule: (input) =>
      parseWire(SubmoduleSummarySchema, client.upsertSubmodule.mutate(input)),
    deleteSubmodule: (input) =>
      parseWire(DeleteResultSchema, client.deleteSubmodule.mutate(input)),

    listPoints: (input) =>
      parseWire(
        SecurityPointSummarySchema.array(),
        client.listPoints.query(input),
      ),
    getPoint: (id) =>
      parseWire(SecurityPointDetailSchema, client.getPoint.query({ id })),
    upsertPoints: (input) =>
      parseWire(
        SecurityPointSummarySchema.array(),
        client.upsertPoints.mutate(input),
      ),
    markPointsStale: (input) =>
      parseWire(
        MarkPointsStaleResultSchema,
        client.markPointsStale.mutate(input),
      ),
    deletePoint: (input) =>
      parseWire(DeleteResultSchema, client.deletePoint.mutate(input)),
    connectPoints: (input) =>
      parseWire(
        PointConnectionSummarySchema,
        client.connectPoints.mutate(input),
      ),
    disconnectPoints: (input) =>
      parseWire(DeleteResultSchema, client.disconnectPoints.mutate(input)),

    listFindings: (input) =>
      parseWire(FindingSummarySchema.array(), client.listFindings.query(input)),
    getFinding: (ref) =>
      parseWire(FindingDetailSchema, client.getFinding.query({ ref })),
    upsertFinding: (input) =>
      parseWire(FindingDetailSchema, client.upsertFinding.mutate(input)),
    updateFinding: (input) =>
      parseWire(FindingDetailSchema, client.updateFinding.mutate(input)),
    deleteFinding: (input) =>
      parseWire(DeleteResultSchema, client.deleteFinding.mutate(input)),

    listScans: (input) =>
      parseWire(ScanSummarySchema.array(), client.listScans.query(input)),
    getScan: (id) => parseWire(ScanSummarySchema, client.getScan.query({ id })),
    logScan: (input) =>
      parseWire(ScanSummarySchema, client.logScan.mutate(input)),
    deleteScan: (input) =>
      parseWire(DeleteResultSchema, client.deleteScan.mutate(input)),

    listLearnings: (input) =>
      parseWire(
        LearningSummarySchema.array(),
        client.listLearnings.query(input),
      ),
    upsertLearning: (input) =>
      parseWire(LearningSummarySchema, client.upsertLearning.mutate(input)),
    deleteLearning: (input) =>
      parseWire(DeleteResultSchema, client.deleteLearning.mutate(input)),

    attackSurfaceMap: (projectSlug) =>
      parseWire(
        AttackSurfaceMapSchema,
        client.attackSurfaceMap.query({ projectSlug }),
      ),
  };
}

const TrpcErrorDataSchema = z.looseObject({ code: z.string() });

export type SecurityRefusal = {
  readonly code: string;
  readonly message: string;
};

/** The server's typed refusal, or null for transport/contract failures. */
export function securityRefusal(error: unknown): SecurityRefusal | null {
  if (!(error instanceof TRPCClientError)) return null;
  const parsed = TrpcErrorDataSchema.safeParse(error.data);
  if (!parsed.success) return null;
  return {
    code: parsed.data.code,
    message: error.message,
  };
}

/** Map a Tracker session envelope into a validated security `ActorInput`. */
export function securityActor(envelope: ActorEnvelope): ActorInput {
  return ActorInputSchema.parse({
    key: envelope.key,
    kind: envelope.kind,
    name: envelope.name.slice(0, 120),
    metadata: envelope.metadata,
  });
}
