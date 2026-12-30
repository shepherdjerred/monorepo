import { z } from "zod";

const StateTypeEnumSchema = z.enum([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);

const IssueSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime().optional(),
  completedAt: z.iso.datetime().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  priority: z.number().int().min(0).max(4).optional(),
  kind: z.string().nullable().optional(),
  urgency: z.enum(["high", "medium", "low"]).nullable().optional(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  project: z
    .object({ slug: z.string().min(1), name: z.string() })
    .nullable()
    .optional(),
  team: z.object({ key: z.string().min(1) }),
  state: z.object({ type: StateTypeEnumSchema }),
});

const PageSchema = z.object({
  items: z.array(IssueSchema),
  nextCursor: z.string().nullable(),
});

const ForumPostItemSchema = z.object({
  id: z.string().min(1),
  identifier: z.string().min(1),
  kind: z.enum(["notice", "discussion", "question", "decision"]),
  title: z.string(),
  scopes: z.array(z.string()).default([]),
  creator: z.object({ key: z.string().min(1) }),
  owner: z
    .object({ key: z.string().min(1) })
    .nullable()
    .default(null),
  exitCondition: z.string().nullable().default(null),
  expiresAt: z.string().nullable().default(null),
  replyCount: z.number().int().nonnegative().default(0),
  answered: z.boolean().default(false),
  createdAt: z.iso.datetime(),
  lastActivityAt: z.iso.datetime(),
});

const ForumPageSchema = z.object({
  items: z.array(ForumPostItemSchema),
  nextCursor: z.string().nullable(),
});

const ProjectListSchema = z.array(
  z.object({
    id: z.string().min(1),
    slug: z.string().min(1),
    name: z.string(),
  }),
);

function accumulateProjectCounts(
  projects: readonly { id: string; slug: string; name: string }[],
  open: readonly { projectSlug?: string }[],
  completed: readonly {
    projectSlug?: string;
    completedAt?: string | null;
    updatedAt?: string;
    createdAt: string;
  }[],
  cutoffMs: number,
): Map<string, { open: number; completed: number; completed7d: number }> {
  const countsBySlug = new Map<
    string,
    { open: number; completed: number; completed7d: number }
  >();
  for (const project of projects) {
    countsBySlug.set(project.slug, { open: 0, completed: 0, completed7d: 0 });
  }
  for (const issue of open) {
    const entry =
      issue.projectSlug === undefined
        ? undefined
        : countsBySlug.get(issue.projectSlug);
    if (entry !== undefined) {
      entry.open += 1;
    }
  }
  for (const issue of completed) {
    const entry =
      issue.projectSlug === undefined
        ? undefined
        : countsBySlug.get(issue.projectSlug);
    if (entry !== undefined) {
      entry.completed += 1;
      const stamp = issue.completedAt ?? issue.updatedAt ?? issue.createdAt;
      if (Date.parse(stamp) >= cutoffMs) {
        entry.completed7d += 1;
      }
    }
  }
  return countsBySlug;
}

function mapTrackerIssue(
  issue: z.infer<typeof IssueSchema>,
  publicUrl: string,
) {
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    createdAt: issue.createdAt,
    ...(issue.updatedAt === undefined ? {} : { updatedAt: issue.updatedAt }),
    ...(issue.completedAt === undefined
      ? {}
      : { completedAt: issue.completedAt }),
    ...(issue.dueDate === undefined ? {} : { dueDate: issue.dueDate }),
    ...(issue.priority === undefined ? {} : { priority: issue.priority }),
    ...(issue.kind === undefined ? {} : { kind: issue.kind }),
    ...(issue.urgency === undefined ? {} : { urgency: issue.urgency }),
    ...(issue.labels === undefined
      ? {}
      : { labels: issue.labels.map((label) => label.name) }),
    ...(issue.project === null || issue.project === undefined
      ? {}
      : {
          projectSlug: issue.project.slug,
          projectName: issue.project.name,
        }),
    team: issue.team.key,
    stateType: issue.state.type,
    url: `${publicUrl}/issues/${issue.identifier}`,
  };
}

export const trackerSchemas = {
  PageSchema,
  ForumPageSchema,
  ProjectListSchema,
  accumulateProjectCounts,
  mapTrackerIssue,
};
