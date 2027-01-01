import type { MutationContext } from "#application/unit-of-work.ts";
import { TrackerError } from "#domain/error.ts";
import {
  identifier,
  resolveIssuePriority,
  transitionTimestamps,
} from "#domain/issue.ts";
import type { CreateIssueInput } from "#shared/schema.ts";
import { z } from "zod";
import { assertParent, findParentId } from "#infrastructure/issue-hierarchy.ts";
import {
  addLabels,
  audit,
  commitAttachments,
  dueDateColumn,
  findIssue,
  lockIssue,
  presentIssue,
  resolveAssignee,
  resolveProject,
  resolveState,
} from "#infrastructure/issue-repository.ts";

const createSizing = (input: CreateIssueInput) => ({
  kind: input.kind ?? null,
  urgency: input.urgency ?? null,
  impact: input.impact ?? null,
  effort: input.effort ?? null,
});

export type SupportIssueReceipt = {
  readonly externalRef: string;
  readonly sourceMetadata: { readonly supportFingerprint: string };
};
const supportReceiptMetadata = z.object({ supportFingerprint: z.string() });

export async function replaySupportIssue(
  { db }: MutationContext,
  source: SupportIssueReceipt,
) {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${source.externalRef}, 0))`;
  const existing = await db.issue.findUnique({
    where: { externalRef: source.externalRef },
    select: {
      number: true,
      team: { select: { key: true } },
      sourceMetadata: true,
    },
  });
  if (existing === null) return null;
  const metadata = supportReceiptMetadata.safeParse(existing.sourceMetadata);
  if (
    existing.team.key !== "AI" ||
    metadata.data?.supportFingerprint !==
      source.sourceMetadata.supportFingerprint
  ) {
    throw new TrackerError(
      "CONFLICT",
      "This Support case already has Tracker work with a different summary",
    );
  }
  return presentIssue(
    await findIssue(db, identifier(existing.team.key, existing.number)),
  );
}

export async function createIssue(
  context: MutationContext,
  input: CreateIssueInput,
  source: SupportIssueReceipt | undefined,
) {
  const { db, actor } = context;
  const teams = await db.$queryRaw<
    { id: string; issueCounter: number }[]
  >`UPDATE "Team" SET "issueCounter" = "issueCounter" + 1 WHERE "key" = ${input.teamKey} RETURNING "id", "issueCounter"`;
  const team = teams[0];
  if (team === undefined)
    throw new TrackerError("BAD_REQUEST", `Unknown team ${input.teamKey}`);
  const state = await resolveState(db, team.id, {
    stateName: input.stateName,
    stateType:
      input.stateType ?? (input.stateName === undefined ? "triage" : undefined),
  });
  await db.$queryRaw`SELECT "id" FROM "WorkflowState" WHERE "id" = ${state.id} FOR UPDATE`;
  // The counter update above holds the team row: the hierarchy lock.
  const parentId = (await findParentId(db, input.parentIdentifier)) ?? null;
  if (parentId !== null) {
    await lockIssue(db, parentId);
    await assertParent(db, { id: null, teamId: team.id }, parentId);
  }
  const tail = await db.issue.aggregate({
    where: { stateId: state.id },
    _max: { boardOrder: true },
  });
  const sizing = createSizing(input);
  const resolved = resolveIssuePriority(
    {
      priority: 0,
      priorityManual: false,
      impact: null,
      urgency: null,
      voteCount: 0,
    },
    {
      priority: input.priority,
      priorityManual: input.priorityManual,
      impact: sizing.impact,
      urgency: sizing.urgency,
    },
  );
  const issue = await db.issue.create({
    data: {
      teamId: team.id,
      number: team.issueCounter,
      creatorId: actor.id,
      title: input.title,
      description: input.description,
      ...source,
      priority: resolved.priority,
      priorityManual: resolved.priorityManual,
      ...sizing,
      stateId: state.id,
      projectId: (await resolveProject(db, input.projectSlug)) ?? null,
      assigneeId: (await resolveAssignee(db, input.assigneeKey)) ?? null,
      parentId,
      dueDate: dueDateColumn(input.dueDate ?? null),
      boardOrder: (tail._max.boardOrder ?? 0) + 1024,
      ...transitionTimestamps(
        state.type,
        { startedAt: null, completedAt: null, canceledAt: null },
        new Date(),
      ),
    },
  });
  await addLabels(db, issue.id, team.id, input.labels);
  await commitAttachments(context, input.attachmentIds, issue.id);
  const created = presentIssue(
    await findIssue(db, identifier(input.teamKey, issue.number)),
  );
  await audit(context, {
    entityType: "issue",
    entityId: issue.id,
    issueId: issue.id,
    issueIdentifier: created.identifier,
    action: "created",
    after: created,
  });
  return created;
}
