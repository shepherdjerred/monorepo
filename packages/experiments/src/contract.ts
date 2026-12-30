import { z } from "zod";

export const EXPERIMENT_IDENTIFIER_PREFIX = "EXP-";
const MAX_PG_INT = 2_147_483_647;

export function formatExperimentIdentifier(number: number): string {
  return `${EXPERIMENT_IDENTIFIER_PREFIX}${String(number)}`;
}

export function parseExperimentIdentifier(raw: string): number | null {
  const match = /^exp-([1-9]\d*)$/iu.exec(raw.trim());
  if (match?.[1] === undefined) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= MAX_PG_INT
    ? parsed
    : null;
}

export const ExperimentIdentifierSchema = z
  .string()
  .regex(/^EXP-[1-9]\d*$/u, "Expected experiment identifier like EXP-14");

export const ExperimentRefSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      z.uuid().safeParse(value).success ||
      parseExperimentIdentifier(value) !== null,
    "Expected experiment UUID or identifier like EXP-14",
  )
  .transform((value) => {
    const parsed = parseExperimentIdentifier(value);
    return parsed === null
      ? value.toLowerCase()
      : formatExperimentIdentifier(parsed);
  });

export const EXPERIMENTS_API_PATH = "/api/v1/experiments";
export const EXPERIMENTS_REVIEW_SUMMARY_PATH = "/internal/v1/review-summary";
export const EXPERIMENTS_OPERATOR_HEADER = "X-Experiments-Operator";
export const EXPERIMENTS_MAX_BODY_BYTES = 384 * 1024;

export const ExperimentIdSchema = z.uuid().toLowerCase();
export const ExperimentStatusSchema = z.enum([
  "draft",
  "running",
  "decided",
  "discarded",
]);
export const ExperimentViewSchema = z.enum([
  "all",
  "due",
  "running",
  "drafts",
  "decided",
  "discarded",
]);
export const ExperimentDecisionSchema = z.enum([
  "keep",
  "revert",
  "inconclusive",
]);
export const ExperimentReviewOutcomeSchema = ExperimentDecisionSchema.or(
  z.literal("extend"),
);
const date = z.iso.date();
const timestamp = z.iso.datetime({ offset: true });
const headline = z.string().trim().min(1).max(200);
const text = z.string().trim().max(8000);
const requiredText = text.min(1);
const revision = z.int().positive();

export const ExperimentPlanSchema = z.strictObject({
  change: text,
  hypothesis: text,
  scope: text,
  successCriteria: text,
  measurementMethod: text,
  baseline: text,
  guardrails: text,
});

const deployment = z
  .string()
  .regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/u)
  .max(150);
const flagKey = z
  .string()
  .regex(/^[a-zA-Z0-9][\w.-]*$/u)
  .max(150);

export const ExperimentLinkSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("tracker"),
    issue: z
      .string()
      .regex(/^[A-Z][A-Z0-9]*-[1-9]\d*$/u)
      .max(32),
  }),
  z.strictObject({ kind: z.literal("flag"), deployment, key: flagKey }),
  z.strictObject({
    kind: z.literal("url"),
    label: headline,
    url: z
      .string()
      .max(2048)
      .pipe(z.url({ protocol: /^https?$/u }))
      .refine((raw) => {
        const url = new URL(raw);
        return url.username === "" && url.password === "";
      }, "Links cannot contain URL credentials"),
  }),
]);

export const FlagChangeSchema = z.strictObject({
  deployment,
  key: flagKey,
  before: text,
  after: text,
  revision: z.int().nonnegative(),
  changedAt: timestamp,
});

const attribution = { actor: headline, at: timestamp, revision };
export const ExperimentEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...attribution, kind: z.literal("created") }),
  z.strictObject({ ...attribution, kind: z.literal("edited") }),
  z.strictObject({ ...attribution, kind: z.literal("started") }),
  z.strictObject({
    ...attribution,
    kind: z.literal("discarded"),
    reason: requiredText.optional(),
  }),
  z.strictObject({
    ...attribution,
    kind: z.literal("amendment"),
    rationale: requiredText,
    plan: ExperimentPlanSchema,
  }),
  z.strictObject({
    ...attribution,
    kind: z.literal("link"),
    link: ExperimentLinkSchema,
  }),
  z.strictObject({
    ...attribution,
    kind: z.literal("evidence"),
    note: requiredText,
    link: ExperimentLinkSchema.optional(),
    flagChange: FlagChangeSchema.optional(),
  }),
  z.strictObject({
    ...attribution,
    kind: z.literal("handoff"),
    fromOwner: headline,
    toOwner: headline,
    note: requiredText.optional(),
  }),
  z.strictObject({
    ...attribution,
    kind: z.literal("review"),
    outcome: ExperimentReviewOutcomeSchema,
    rationale: requiredText,
    reviewDate: date.optional(),
    waiveEvidenceReason: requiredText.optional(),
  }),
]);

export const ExperimentSummarySchema = z.strictObject({
  id: ExperimentIdSchema,
  identifier: ExperimentIdentifierSchema.optional(),
  revision,
  title: headline,
  owner: headline,
  status: ExperimentStatusSchema,
  reviewDate: date.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  startedAt: timestamp.nullable(),
  decidedAt: timestamp.nullable(),
  isDue: z.boolean(),
  decision: ExperimentDecisionSchema.nullable(),
  evidenceCount: z.int().nonnegative(),
  lastEvidenceAt: timestamp.nullable(),
});

export const ExperimentSchema = ExperimentSummarySchema.extend({
  plan: ExperimentPlanSchema,
  originalPlan: ExperimentPlanSchema.nullable(),
  originalReviewDate: date.nullable(),
  timeline: z.array(ExperimentEventSchema),
});

export const ExperimentListSchema = z.strictObject({
  items: z.array(ExperimentSummarySchema),
});
export const ExperimentListQuerySchema = z.strictObject({
  view: ExperimentViewSchema.optional(),
  q: z.string().trim().max(200).optional(),
});

const requestId = z.uuid().toLowerCase();
const mutation = { requestId, expectedRevision: revision };
const draftFields = {
  plan: ExperimentPlanSchema.partial().optional(),
  reviewDate: date.nullable().optional(),
};

export const CreateExperimentSchema = z.strictObject({
  requestId,
  title: headline,
  owner: headline,
  ...draftFields,
});
export const EditExperimentSchema = z
  .strictObject({
    ...mutation,
    title: headline.optional(),
    owner: headline.optional(),
    ...draftFields,
  })
  .refine(
    ({ title, owner, plan, reviewDate }) =>
      title !== undefined ||
      owner !== undefined ||
      reviewDate !== undefined ||
      Object.keys(plan ?? {}).length > 0,
    "Provide at least one draft change",
  );
export const StartExperimentSchema = z.strictObject(mutation);
export const DiscardExperimentSchema = z.strictObject({
  ...mutation,
  reason: requiredText.optional(),
});
export const AmendExperimentSchema = z.strictObject({
  ...mutation,
  rationale: requiredText,
  plan: ExperimentPlanSchema.partial().refine(
    (plan) => Object.keys(plan).length > 0,
    "Provide at least one plan change",
  ),
});
export const LinkExperimentSchema = z.strictObject({
  ...mutation,
  link: ExperimentLinkSchema,
});
export const EvidenceExperimentSchema = z.strictObject({
  ...mutation,
  note: requiredText,
  link: ExperimentLinkSchema.optional(),
  flagChange: FlagChangeSchema.optional(),
});
export const HandoffExperimentSchema = z.strictObject({
  ...mutation,
  toOwner: headline,
  note: requiredText.optional(),
});
export const ReviewExperimentSchema = z
  .strictObject({
    ...mutation,
    outcome: ExperimentReviewOutcomeSchema,
    rationale: requiredText,
    reviewDate: date.optional(),
    waiveEvidenceReason: requiredText.optional(),
  })
  .refine(
    ({ outcome, reviewDate }) =>
      (outcome === "extend") === (reviewDate !== undefined),
    "Provide a review date only when extending the experiment",
  )
  .refine(
    ({ outcome, waiveEvidenceReason }) =>
      waiveEvidenceReason === undefined ||
      outcome === "keep" ||
      outcome === "revert",
    "Evidence waiver is only valid for keep or revert decisions",
  );

export const ExperimentErrorSchema = z.strictObject({
  error: z.string(),
  code: z.string(),
});
const REVIEW_SUMMARY_DUE_LIMIT = 20;
const DueExperimentSummarySchema = z.strictObject({
  id: ExperimentIdSchema,
  identifier: ExperimentIdentifierSchema.optional(),
  title: headline,
  owner: headline,
  reviewDate: date,
  evidenceCount: z.int().nonnegative(),
  lastEvidenceAt: timestamp.nullable(),
  overdueDays: z.int().nonnegative(),
});
export const ExperimentReviewSummarySchema = z.strictObject({
  dueCount: z.int().nonnegative(),
  runningCount: z.int().nonnegative(),
  missingEvidenceCount: z.int().nonnegative(),
  dueMissingEvidenceCount: z.int().nonnegative(),
  dueExperiments: z
    .array(DueExperimentSummarySchema)
    .max(REVIEW_SUMMARY_DUE_LIMIT),
  dueTruncated: z.boolean(),
});

const DAY_MS = 86_400_000;
const RetentionInputSchema = z.strictObject({
  dryRun: z.boolean().default(true),
  retentionDays: z.int().min(1).max(3650).default(90),
  batchSize: z.int().min(1).max(500).default(100),
  excludeIds: z.array(ExperimentRefSchema).max(500).default([]),
});
const RetentionResultSchema = z.strictObject({
  dryRun: z.boolean(),
  cutoff: timestamp,
  retentionDays: z.int().min(1).max(3650),
  batchSize: z.int().min(1).max(500),
  candidateCount: z.int().nonnegative(),
  deletedCount: z.int().nonnegative(),
  hasMore: z.boolean(),
  sampleIds: z.array(ExperimentIdSchema),
});

export const ExperimentRetention = {
  input: RetentionInputSchema,
  result: RetentionResultSchema,
  sampleLimit: 20,
  cutoff: (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS),
  parseExcluded(refs: readonly string[]) {
    const ids = new Set<string>();
    const numbers = new Set<number>();
    for (const ref of refs) {
      const n = parseExperimentIdentifier(ref);
      if (n === null) ids.add(ref.toLowerCase());
      else numbers.add(n);
    }
    return { ids, numbers };
  },
  isEligible(
    row: {
      id: string;
      number?: number | null;
      status: z.infer<typeof ExperimentStatusSchema>;
      updatedAt: Date | string;
      timeline: readonly z.infer<typeof ExperimentEventSchema>[];
    },
    cutoff: Date,
    excluded: { ids: ReadonlySet<string>; numbers: ReadonlySet<number> },
  ): boolean {
    if (row.status !== "decided" && row.status !== "discarded") return false;
    const ms =
      row.updatedAt instanceof Date
        ? row.updatedAt.getTime()
        : Date.parse(row.updatedAt);
    if (!Number.isFinite(ms) || ms >= cutoff.getTime()) return false;
    if (excluded.ids.has(row.id.toLowerCase())) return false;
    if (
      row.number !== undefined &&
      row.number !== null &&
      excluded.numbers.has(row.number)
    )
      return false;
    return !row.timeline.some(
      (e) =>
        e.kind === "link" ||
        (e.kind === "evidence" &&
          (e.link !== undefined || e.flagChange !== undefined)),
    );
  },
};

export type Experiment = z.infer<typeof ExperimentSchema>;
export type ExperimentSummary = z.infer<typeof ExperimentSummarySchema>;
export type ExperimentPlan = z.infer<typeof ExperimentPlanSchema>;
export type ExperimentEvent = z.infer<typeof ExperimentEventSchema>;
export type ExperimentLink = z.infer<typeof ExperimentLinkSchema>;
export type ExperimentListQuery = z.infer<typeof ExperimentListQuerySchema>;
export type ExperimentReviewOutcome = z.infer<
  typeof ExperimentReviewOutcomeSchema
>;
export type FlagChange = z.infer<typeof FlagChangeSchema>;
