import type {
  ListAgentsInput,
  ListAgentsOutput,
  WorkerVitalsRecord,
} from "#shared/contract.ts";
import {
  ACTIVE_ASSIGNMENT_STATUSES,
  AgentAssignmentRecordSchema,
  type AgentAssignmentRecord,
  type AssignmentStatus,
  type DispatchProvider,
  type EnqueueDispatchInput,
  type ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";

export type StoredAssignment = AgentAssignmentRecord & {
  readonly issueDescription: string | null;
  readonly issueEffort: string | null;
  readonly issueKind: string | null;
  readonly issueLabels: readonly string[];
  readonly note: string | null;
};

export type EnqueueStoredResult = {
  readonly assignment: StoredAssignment;
  readonly created: boolean;
};

export type AssignmentUpdatePatch = {
  /** Apply the patch only while the row still has this status; else null. */
  readonly expectedStatus?: AssignmentStatus | undefined;
  readonly status?: AssignmentStatus | undefined;
  readonly provider?: DispatchProvider | null | undefined;
  readonly workerMachine?: string | null | undefined;
  readonly sessionRef?: string | null | undefined;
  readonly workspaceRef?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly prNumber?: number | null | undefined;
  readonly prUrl?: string | null | undefined;
  readonly questionSummary?: string | null | undefined;
  readonly lastError?: string | null | undefined;
  readonly dispatchedAt?: Date | null | undefined;
  readonly completedAt?: Date | null | undefined;
};

export type ForumResourceLease = {
  readonly machineId: string;
  readonly lock: string;
  readonly noticeIdentifier?: string | undefined;
  readonly title?: string | undefined;
};

export type QuotaSource = {
  /** Every provider; one without a reading counts as fully available. */
  readonly listQuotas: () => Promise<readonly ProviderQuotaSnapshot[]>;
  /** Only providers with a reading, or null when usage could not be read. */
  readonly measureQuotas: () => Promise<
    readonly ProviderQuotaSnapshot[] | null
  >;
};

export type ForumLeasesSource = {
  readonly listLeases: () => Promise<readonly ForumResourceLease[]>;
};

export type DispatchAssignmentsPort = {
  readonly enqueue: (
    input: EnqueueDispatchInput,
    runtimeKind: string,
    now: Date,
  ) => Promise<EnqueueStoredResult>;
  readonly getById: (id: string) => Promise<StoredAssignment | null>;
  readonly getActiveByIssue: (
    issueIdentifier: string,
  ) => Promise<StoredAssignment | null>;
  readonly listByIssue: (
    issueIdentifier: string,
  ) => Promise<StoredAssignment[]>;
  readonly getActiveByIssues: (
    issueIdentifiers: readonly string[],
  ) => Promise<Record<string, StoredAssignment>>;
  readonly listActive: () => Promise<StoredAssignment[]>;
  readonly listRecent: (limit: number) => Promise<StoredAssignment[]>;
  readonly update: (
    id: string,
    patch: AssignmentUpdatePatch,
    now: Date,
  ) => Promise<StoredAssignment | null>;
  readonly cancel: (
    id: string,
    reason: string,
    now: Date,
  ) => Promise<StoredAssignment | null>;
};

export type DispatchAgentsPort = {
  readonly listWorkerVitals: () => Promise<WorkerVitalsRecord[]>;
  readonly touchWorkerDispatchedAt: (
    machineId: string,
    dispatchedAt: Date,
  ) => Promise<void>;
  readonly listAgents: (input: ListAgentsInput) => Promise<ListAgentsOutput>;
};

const ACTIVE_STATUS_SET = new Set<AssignmentStatus>(ACTIVE_ASSIGNMENT_STATUSES);

export function isActiveAssignmentStatus(status: AssignmentStatus): boolean {
  return ACTIVE_STATUS_SET.has(status);
}

export function createQueuedAssignment(
  input: EnqueueDispatchInput,
  runtimeKind: string,
  now: Date,
): StoredAssignment {
  const iso = now.toISOString();
  return {
    id: crypto.randomUUID(),
    issueIdentifier: input.issueIdentifier,
    issueTitle: input.issueTitle ?? null,
    issueDescription: input.issueDescription ?? null,
    issueEffort: input.issueEffort ?? null,
    issueKind: input.issueKind ?? null,
    issueLabels: [...(input.issueLabels ?? [])],
    status: "queued",
    requestedProvider: input.provider,
    provider: null,
    requestedWorker: input.worker ?? null,
    workerMachine: null,
    runtimeKind,
    sessionRef: null,
    workspaceRef: null,
    branch: null,
    prNumber: null,
    prUrl: null,
    resourceLocks: [...(input.resourceLocks ?? [])],
    questionSummary: null,
    lastError: null,
    note: input.note ?? null,
    requestedBy: input.requestedBy ?? null,
    createdAt: iso,
    updatedAt: iso,
    dispatchedAt: null,
    completedAt: null,
  };
}

export function toPublicAssignment(
  stored: StoredAssignment,
): AgentAssignmentRecord {
  return AgentAssignmentRecordSchema.parse({
    id: stored.id,
    issueIdentifier: stored.issueIdentifier,
    issueTitle: stored.issueTitle,
    status: stored.status,
    requestedProvider: stored.requestedProvider,
    provider: stored.provider,
    requestedWorker: stored.requestedWorker,
    workerMachine: stored.workerMachine,
    runtimeKind: stored.runtimeKind,
    sessionRef: stored.sessionRef,
    workspaceRef: stored.workspaceRef,
    branch: stored.branch,
    prNumber: stored.prNumber,
    prUrl: stored.prUrl,
    resourceLocks: [...stored.resourceLocks],
    questionSummary: stored.questionSummary,
    lastError: stored.lastError,
    requestedBy: stored.requestedBy,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    dispatchedAt: stored.dispatchedAt,
    completedAt: stored.completedAt,
  });
}
