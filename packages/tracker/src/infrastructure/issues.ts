import { Prisma } from "#generated/prisma/client.ts";
import type { UnitOfWork } from "#application/unit-of-work.ts";
import { TrackerError } from "#domain/error.ts";
import {
  midpoint,
  resolveIssuePriority,
  transitionTimestamps,
} from "#domain/issue.ts";
import type {
  BulkUpdateIssuesInput,
  CreateIssueInput,
  UpdateIssueInput,
} from "#shared/schema.ts";
import type { ActorEnvelope } from "#shared/actor.ts";
import {
  NOOP_TRACKER_AGENTS_REPORTER,
  type TrackerAgentsReporter,
} from "./agents-registry.ts";
import type { Database } from "./database.ts";
import { lockHierarchy, lockIssues } from "./issue-hierarchy.ts";
import { rebalanceColumnOrder } from "./issue-board.ts";
import {
  createIssue,
  replaySupportIssue,
  type SupportIssueReceipt,
} from "./issue/create.ts";
import { updateIssues } from "./issue-update.ts";
import {
  IssueQueries,
  audit,
  findIssue,
  lockIssue,
  presentIssue,
} from "./issue-repository.ts";

export class Issues extends IssueQueries {
  constructor(
    database: Database,
    private readonly unit: UnitOfWork,
    private readonly agents: TrackerAgentsReporter = NOOP_TRACKER_AGENTS_REPORTER,
  ) {
    super(database);
  }
  async create(
    input: CreateIssueInput,
    requestId: string,
    source?: SupportIssueReceipt,
  ) {
    const result = await this.unit.run(
      input.actor,
      requestId,
      async (context) => {
        const existing =
          source === undefined
            ? null
            : await replaySupportIssue(context, source);
        return existing === null
          ? { issue: await createIssue(context, input, source), created: true }
          : { issue: existing, created: false };
      },
    );
    if (result.created) {
      this.agents.recordIssueCreated(
        input.actor,
        { identifier: result.issue.identifier, title: result.issue.title },
        result.issue.assignee?.key,
      );
    }
    return result.issue;
  }

  async update(input: UpdateIssueInput, requestId: string) {
    const result = await this.unit.run(
      input.actor,
      requestId,
      async (context) => {
        const [updated] = await updateIssues(
          context,
          [input.identifier],
          input,
          input.expectedRevision === undefined
            ? {}
            : { [input.identifier]: input.expectedRevision },
        );
        if (updated === undefined)
          throw new Error("The update returned no issue");
        return updated;
      },
    );
    if (typeof input.assigneeKey === "string" && result.assignee !== null) {
      this.agents.recordIssueAssigned(
        input.actor,
        { identifier: result.identifier, title: result.title },
        result.assignee.key,
      );
    }
    return result;
  }

  /** One patch for many issues, all-or-nothing; items keep the input order. */
  async bulkUpdate(input: BulkUpdateIssuesInput, requestId: string) {
    const result = await this.unit.run(
      input.actor,
      requestId,
      async (context) => ({
        items: await updateIssues(
          context,
          input.identifiers,
          { ...input.patch, attachmentIds: [] },
          input.expectedRevisions,
        ),
      }),
    );
    if (typeof input.patch.assigneeKey === "string") {
      for (const item of result.items) {
        if (item.assignee !== null) {
          this.agents.recordIssueAssigned(
            input.actor,
            { identifier: item.identifier, title: item.title },
            item.assignee.key,
          );
        }
      }
    }
    return result;
  }

  move(
    input: {
      actor: ActorEnvelope;
      identifier: string;
      stateId: string;
      beforeId?: string | undefined;
      afterId?: string | undefined;
      expectedRevision: number;
    },
    requestId: string,
  ) {
    return this.unit.run(input.actor, requestId, async (context) => {
      const { db } = context;
      const initial = await findIssue(db, input.identifier);
      const stateIds = [initial.stateId, input.stateId].sort();
      await db.$queryRaw`SELECT "id" FROM "WorkflowState" WHERE "id" IN (${Prisma.join(stateIds)}) ORDER BY "id" FOR UPDATE`;
      await lockIssue(db, initial.id);
      const before = await findIssue(db, input.identifier);
      if (before.revision !== input.expectedRevision)
        throw new TrackerError(
          "CONFLICT",
          "This issue changed. Reload the board.",
        );
      if (before.stateId !== initial.stateId)
        throw new TrackerError(
          "CONFLICT",
          "The issue moved. Reload the board.",
        );
      const state = await db.workflowState.findFirst({
        where: { id: input.stateId, teamId: before.teamId },
      });
      if (state === null)
        throw new TrackerError("BAD_REQUEST", "Unknown state for this team");
      const column = await db.issue.findMany({
        where: { stateId: state.id, id: { not: before.id }, archivedAt: null },
        orderBy: [{ boardOrder: "asc" }, { id: "asc" }],
      });
      const leftIndex =
        input.beforeId === undefined
          ? -1
          : column.findIndex(({ id }) => id === input.beforeId);
      const rightIndex =
        input.afterId === undefined
          ? column.length
          : column.findIndex(({ id }) => id === input.afterId);
      if (
        (input.beforeId !== undefined && leftIndex < 0) ||
        rightIndex < 0 ||
        rightIndex !== leftIndex + 1
      )
        throw new TrackerError(
          "CONFLICT",
          "Board neighbors changed. Reload the board.",
        );
      const order =
        midpoint(
          column[leftIndex]?.boardOrder,
          column[rightIndex]?.boardOrder,
        ) ??
        (await rebalanceColumnOrder(context, {
          teamKey: before.team.key,
          column,
          leftIndex,
          rightIndex,
        }));
      if (order === null) throw new Error("Rebalanced board has no midpoint");
      await db.issue.update({
        where: { id: before.id },
        data: {
          stateId: state.id,
          boardOrder: order,
          revision: { increment: 1 },
          ...transitionTimestamps(state.type, before, new Date()),
        },
      });
      const result = presentIssue(await findIssue(db, input.identifier));
      await audit(context, {
        entityType: "issue",
        entityId: before.id,
        issueId: before.id,
        issueIdentifier: input.identifier,
        action: "moved",
        before: presentIssue(before),
        after: result,
      });
      return result;
    });
  }

  delete(
    input: {
      actor: ActorEnvelope;
      identifier: string;
      expectedRevision: number;
    },
    requestId: string,
  ) {
    return this.unit.run(input.actor, requestId, async (context) => {
      const before = await findIssue(context.db, input.identifier);
      await lockHierarchy(context.db, before.teamId);
      await context.db
        .$queryRaw`SELECT "id" FROM "WorkflowState" WHERE "id" = ${before.stateId} FOR UPDATE`;
      // Deleting detaches the sub-issues, which rewrites their rows.
      const children = await context.db.issue.findMany({
        where: { parentId: before.id },
        select: { id: true },
      });
      await lockIssues(context.db, [
        before.id,
        ...children.map(({ id }) => id),
      ]);
      const current = await findIssue(context.db, input.identifier);
      if (current.stateId !== before.stateId)
        throw new TrackerError(
          "CONFLICT",
          "The issue moved. Reload before deleting.",
        );
      if (current.revision !== input.expectedRevision)
        throw new TrackerError(
          "CONFLICT",
          "This issue changed. Reload before deleting.",
        );
      const snapshot = await this.byIdentifier(
        input.identifier,
        undefined,
        context.db,
      );
      await audit(context, {
        entityType: "issue",
        entityId: current.id,
        issueIdentifier: input.identifier,
        action: "deleted",
        before: snapshot,
      });
      await context.db.issue.delete({ where: { id: current.id } });
      return { deleted: true };
    });
  }

  vote(
    input: {
      actor: ActorEnvelope;
      identifier: string;
      note?: string | undefined;
    },
    remove: boolean,
    requestId: string,
  ) {
    return this.unit.run(input.actor, requestId, async (context) => {
      const { db, actor } = context;
      const initial = await findIssue(db, input.identifier);
      await lockIssue(db, initial.id);
      const issue = await findIssue(db, input.identifier);
      const where = {
        issueId_actorId: { issueId: issue.id, actorId: actor.id },
      };
      const before = await db.vote.findUnique({ where });
      await (remove
        ? db.vote.deleteMany({
            where: { issueId: issue.id, actorId: actor.id },
          })
        : db.vote.upsert({
            where,
            create: {
              issueId: issue.id,
              actorId: actor.id,
              note: input.note ?? null,
            },
            update: input.note === undefined ? {} : { note: input.note },
          }));
      const count = await db.vote.count({ where: { issueId: issue.id } });
      const changed = remove
        ? before !== null
        : before === null ||
          (input.note !== undefined && input.note !== before.note);
      if (changed) {
        const resolved = resolveIssuePriority(issue, { voteCount: count });
        await db.issue.update({
          where: { id: issue.id },
          data: { voteCount: count, priority: resolved.priority },
        });
        await audit(context, {
          entityType: "vote",
          entityId: `${issue.id}:${actor.id}`,
          issueId: issue.id,
          issueIdentifier: input.identifier,
          action: remove ? "removed" : "cast",
          ...(before === null ? {} : { before }),
          ...(remove ? {} : { after: { note: input.note ?? null } }),
        });
      }
      return { voteCount: count, viewerVoted: !remove };
    });
  }
}
