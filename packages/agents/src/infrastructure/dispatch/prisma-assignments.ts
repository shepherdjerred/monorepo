import {
  ACTIVE_ASSIGNMENT_STATUSES,
  AgentAssignmentRecordSchema,
  type EnqueueDispatchInput,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  Prisma,
  type AgentAssignment as PrismaAgentAssignmentRow,
  type PrismaClient,
} from "#generated/prisma/client.ts";
import type {
  AssignmentUpdatePatch,
  EnqueueStoredResult,
  StoredAssignment,
} from "#domain/dispatch/ports.ts";
import {
  pickScalarAssignmentPatch,
  type AssignmentsStore,
} from "#infrastructure/dispatch/assignments-store.ts";

const ACTIVE_STATUS_VALUES = [...ACTIVE_ASSIGNMENT_STATUSES];

function toStoredAssignment(row: PrismaAgentAssignmentRow): StoredAssignment {
  const base = AgentAssignmentRecordSchema.parse({
    id: row.id,
    issueIdentifier: row.issueIdentifier,
    issueTitle: row.issueTitle,
    status: row.status,
    requestedProvider: row.requestedProvider,
    provider: row.provider,
    requestedWorker: row.requestedWorker,
    workerMachine: row.workerMachine,
    runtimeKind: row.runtimeKind,
    sessionRef: row.sessionRef,
    workspaceRef: row.workspaceRef,
    branch: row.branch,
    prNumber: row.prNumber,
    prUrl: row.prUrl,
    resourceLocks: row.resourceLocks,
    questionSummary: row.questionSummary,
    lastError: row.lastError,
    requestedBy: row.requestedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    dispatchedAt: row.dispatchedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
  });
  return {
    ...base,
    issueDescription: row.issueDescription,
    issueEffort: row.issueEffort,
    issueKind: row.issueKind,
    issueLabels: [...row.issueLabels],
    note: row.note,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function isRecordNotFound(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2025"
  );
}

function buildUpdateData(
  patch: AssignmentUpdatePatch,
  now: Date,
): Prisma.AgentAssignmentUpdateInput {
  return {
    ...pickScalarAssignmentPatch(patch),
    ...(patch.dispatchedAt === undefined
      ? {}
      : { dispatchedAt: patch.dispatchedAt }),
    ...(patch.completedAt === undefined
      ? {}
      : { completedAt: patch.completedAt }),
    updatedAt: now,
  };
}

function buildCreateData(
  input: EnqueueDispatchInput,
  runtimeKind: string,
  now: Date,
): Prisma.AgentAssignmentCreateInput {
  return {
    issueIdentifier: input.issueIdentifier,
    issueTitle: input.issueTitle ?? null,
    issueDescription: input.issueDescription ?? null,
    issueEffort: input.issueEffort ?? null,
    issueKind: input.issueKind ?? null,
    issueLabels: [...(input.issueLabels ?? [])],
    status: "queued",
    requestedProvider: input.provider,
    requestedWorker: input.worker ?? null,
    runtimeKind,
    resourceLocks: [...(input.resourceLocks ?? [])],
    note: input.note ?? null,
    requestedBy: input.requestedBy ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export function createPrismaAssignmentsStore(
  prisma: PrismaClient,
): AssignmentsStore {
  async function findActiveByIssue(
    issueIdentifier: string,
  ): Promise<StoredAssignment | null> {
    const row = await prisma.agentAssignment.findFirst({
      where: {
        issueIdentifier,
        status: { in: ACTIVE_STATUS_VALUES },
      },
      orderBy: { createdAt: "desc" },
    });
    return row === null ? null : toStoredAssignment(row);
  }

  return {
    async enqueue(
      input: EnqueueDispatchInput,
      runtimeKind: string,
      now: Date,
    ): Promise<EnqueueStoredResult> {
      const existing = await findActiveByIssue(input.issueIdentifier);
      const restart =
        input.restartPrReady === true && existing?.status === "pr_ready";
      if (existing !== null && !restart) {
        return { assignment: existing, created: false };
      }
      try {
        const create = prisma.agentAssignment.create({
          data: buildCreateData(input, runtimeKind, now),
        });
        if (existing === null) {
          return {
            assignment: toStoredAssignment(await create),
            created: true,
          };
        }
        // Atomic, so a losing concurrent restart keeps the winner's run.
        const [, created] = await prisma.$transaction([
          prisma.agentAssignment.updateMany({
            where: { id: existing.id, status: "pr_ready" },
            data: { status: "completed", completedAt: now, updatedAt: now },
          }),
          create,
        ]);
        return { assignment: toStoredAssignment(created), created: true };
      } catch (error: unknown) {
        if (isUniqueViolation(error)) {
          const winner = await findActiveByIssue(input.issueIdentifier);
          if (winner !== null) {
            return { assignment: winner, created: false };
          }
        }
        throw error;
      }
    },

    async getById(id: string): Promise<StoredAssignment | null> {
      const row = await prisma.agentAssignment.findUnique({ where: { id } });
      return row === null ? null : toStoredAssignment(row);
    },

    getActiveByIssue: findActiveByIssue,

    async listByIssue(issueIdentifier: string): Promise<StoredAssignment[]> {
      const rows = await prisma.agentAssignment.findMany({
        where: { issueIdentifier },
        orderBy: { createdAt: "desc" },
      });
      return rows.map((row) => toStoredAssignment(row));
    },

    async getActiveByIssues(
      issueIdentifiers: readonly string[],
    ): Promise<Record<string, StoredAssignment>> {
      if (issueIdentifiers.length === 0) return {};
      const rows = await prisma.agentAssignment.findMany({
        where: {
          issueIdentifier: { in: [...issueIdentifiers] },
          status: { in: ACTIVE_STATUS_VALUES },
        },
        orderBy: { createdAt: "desc" },
      });
      const out: Record<string, StoredAssignment> = {};
      for (const row of rows) {
        out[row.issueIdentifier] ??= toStoredAssignment(row);
      }
      return out;
    },

    async listActive(): Promise<StoredAssignment[]> {
      const rows = await prisma.agentAssignment.findMany({
        where: { status: { in: ACTIVE_STATUS_VALUES } },
        orderBy: { createdAt: "asc" },
      });
      return rows.map((row) => toStoredAssignment(row));
    },

    async listRecent(limit: number): Promise<StoredAssignment[]> {
      const rows = await prisma.agentAssignment.findMany({
        orderBy: { createdAt: "desc" },
        take: limit,
      });
      return rows.map((row) => toStoredAssignment(row));
    },

    async update(
      id: string,
      patch: AssignmentUpdatePatch,
      now: Date,
    ): Promise<StoredAssignment | null> {
      try {
        const updated = await prisma.agentAssignment.update({
          where: {
            id,
            ...(patch.expectedStatus === undefined
              ? {}
              : { status: patch.expectedStatus }),
          },
          data: buildUpdateData(patch, now),
        });
        return toStoredAssignment(updated);
      } catch (error: unknown) {
        if (isRecordNotFound(error)) return null;
        throw error;
      }
    },

    async cancel(
      id: string,
      reason: string,
      now: Date,
    ): Promise<StoredAssignment | null> {
      const result = await prisma.agentAssignment.updateMany({
        where: { id, status: { in: ACTIVE_STATUS_VALUES } },
        data: {
          status: "cancelled",
          lastError: reason,
          completedAt: now,
          updatedAt: now,
        },
      });
      if (result.count === 0) return null;
      const row = await prisma.agentAssignment.findUnique({ where: { id } });
      return row === null ? null : toStoredAssignment(row);
    },
  };
}
