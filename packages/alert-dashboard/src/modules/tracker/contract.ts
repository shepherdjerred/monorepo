import { z } from "zod";

export const TrackerTeamKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]*$/u)
  .max(20)
  .refine((value) => value !== "FM", "FM is reserved for forum threads");

export const TrackerIdentifierSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]*-[1-9]\d*$/u)
  .refine(
    (value) => !value.startsWith("FM-"),
    "FM-* identifiers refer to forum threads",
  );

export const TrackerForumIdSchema = z.union([
  z.uuid(),
  z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^FM-[1-9]\d*$/u),
]);

export const TrackerStateTypeSchema = z.enum([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);

export const TrackerUrgencySchema = z.enum(["high", "medium", "low"]);
export const TrackerImpactSchema = z.enum(["high", "medium", "low"]);
export const TrackerEffortSchema = z.enum(["xs", "s", "m", "l", "xl"]);

export const TrackerActorEnvelopeSchema = z.strictObject({
  kind: z.literal("human"),
  key: z.string().regex(/^human:\S+$/u),
  name: z.string().trim().min(1).max(200),
  metadata: z.strictObject({
    harness: z.literal("hub"),
  }),
});
export type TrackerActorEnvelope = z.infer<typeof TrackerActorEnvelopeSchema>;

export const TrackerTeamSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
});

export const TrackerWorkflowStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: TrackerStateTypeSchema,
  color: z.string().optional(),
  position: z.number().optional(),
  teamId: z.string().optional(),
});

export const TrackerLabelSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  color: z.string().optional(),
  teamId: z.string().optional(),
});

export const TrackerActorSummarySchema = z.object({
  key: z.string(),
  name: z.string(),
  kind: z.enum(["human", "agent", "runner"]).optional(),
  lastSeenAt: z.string().optional(),
});
export type TrackerActorSummary = z.infer<typeof TrackerActorSummarySchema>;

export const TrackerProjectSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
});

export const TrackerBootstrapSchema = z.object({
  teams: z.array(TrackerTeamSchema),
  states: z.array(TrackerWorkflowStateSchema),
  labels: z.array(TrackerLabelSchema),
  projects: z.array(TrackerProjectSchema),
  actors: z.array(TrackerActorSummarySchema),
});
export type TrackerBootstrap = z.infer<typeof TrackerBootstrapSchema>;

export const TrackerIssueSchema = z.object({
  id: z.string().optional(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().optional(),
  revision: z.number().int().positive().default(1),
  priority: z.number().int().min(0).max(4).default(0),
  urgency: TrackerUrgencySchema.nullable().optional(),
  impact: TrackerImpactSchema.nullable().optional(),
  effort: TrackerEffortSchema.nullable().optional(),
  team: z.object({ key: z.string(), name: z.string().optional() }).optional(),
  state: z
    .object({
      id: z.string().optional(),
      name: z.string(),
      type: TrackerStateTypeSchema.optional(),
      color: z.string().optional(),
    })
    .optional(),
  assignee: TrackerActorSummarySchema.nullable().optional(),
  labels: z
    .array(
      z.union([
        z.string().transform((name) => ({ name })),
        z.object({ name: z.string(), color: z.string().optional() }),
      ]),
    )
    .default([]),
  updatedAt: z.string().optional(),
});
export type TrackerIssue = z.infer<typeof TrackerIssueSchema>;

export const TrackerForumInboxItemSchema = z.object({
  id: z.string(),
  identifier: z.string().optional(),
  kind: z.string().optional(),
  title: z.string(),
  status: z.string().optional(),
  revision: z.number().int().positive().optional(),
  unread: z.boolean().optional(),
  updatedAt: z.string().optional(),
});
export type TrackerForumInboxItem = z.infer<typeof TrackerForumInboxItemSchema>;

// Strict input schemas intentionally omit `actor` so client-supplied actors
// are rejected before reaching the handler.

export const TriageQueueInputSchema = z
  .strictObject({
    teamKeys: z.array(TrackerTeamKeySchema).max(10).default(["SJ", "AI"]),
    limit: z.number().int().min(1).max(100).default(25),
  })
  .default({ teamKeys: ["SJ", "AI"], limit: 25 });

/** A page of issues; `total` counts every match, not only this page. */
export const TrackerIssuePageSchema = z.object({
  items: z.array(TrackerIssueSchema),
  total: z.number().int().nonnegative(),
});

export type TriageTeamQueue = z.infer<typeof TrackerIssuePageSchema> & {
  readonly teamKey: string;
};

export const TrackerIssuesListInputSchema = z
  .strictObject({
    teamKey: TrackerTeamKeySchema.optional(),
    states: z.array(z.string()).max(20).optional(),
    search: z.string().max(500).optional(),
    limit: z.number().int().min(1).max(100).default(30),
  })
  .default({ limit: 30 });

export const TrackerIssueByIdentifierInputSchema = z.strictObject({
  identifier: TrackerIdentifierSchema,
});

export const TrackerForumInboxInputSchema = z
  .strictObject({
    unreadOnly: z.boolean().default(true),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .default({ unreadOnly: true, limit: 20 });

export const TrackerCreateIssueInputSchema = z.strictObject({
  teamKey: TrackerTeamKeySchema,
  title: z.string().trim().min(1).max(500),
  description: z.string().max(1_000_000).default(""),
  priority: z.number().int().min(0).max(4).optional(),
  urgency: TrackerUrgencySchema.nullable().optional(),
  impact: TrackerImpactSchema.nullable().optional(),
  effort: TrackerEffortSchema.nullable().optional(),
  stateName: z.string().min(1).max(200).optional(),
  stateType: TrackerStateTypeSchema.optional(),
  assigneeKey: z.string().max(500).nullable().optional(),
  labels: z.array(z.string().min(1).max(200)).max(50).default([]),
  projectSlug: z.string().max(100).nullable().optional(),
});

const IssuePatchFields = {
  stateName: z.string().min(1).max(200).optional(),
  stateType: TrackerStateTypeSchema.optional(),
  priority: z.number().int().min(0).max(4).optional(),
  urgency: TrackerUrgencySchema.nullable().optional(),
  impact: TrackerImpactSchema.nullable().optional(),
  effort: TrackerEffortSchema.nullable().optional(),
  assigneeKey: z.string().max(500).nullable().optional(),
  addLabels: z.array(z.string().min(1).max(200)).max(50).optional(),
  removeLabels: z.array(z.string().min(1).max(200)).max(50).optional(),
};

export const TrackerUpdateIssueInputSchema = z.strictObject({
  identifier: TrackerIdentifierSchema,
  expectedRevision: z.number().int().positive(),
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(1_000_000).optional(),
  ...IssuePatchFields,
});

export const TrackerBulkUpdatePatchSchema = z.strictObject(IssuePatchFields);

export const TrackerBulkUpdateInputSchema = z.strictObject({
  identifiers: z.array(TrackerIdentifierSchema).min(1).max(50),
  expectedRevisions: z.record(
    TrackerIdentifierSchema,
    z.number().int().positive(),
  ),
  patch: TrackerBulkUpdatePatchSchema,
});

export const TrackerForumMarkReadInputSchema = z.strictObject({
  id: TrackerForumIdSchema,
  readAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

export const TrackerForumAcknowledgeInputSchema = z.strictObject({
  id: TrackerForumIdSchema,
  expectedRevision: z.number().int().positive().optional(),
  note: z.string().trim().min(1).max(10_000).optional(),
});
