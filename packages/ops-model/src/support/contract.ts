import { z } from "zod";
import type {
  ScoutImageReviewState,
  SupportContentState,
} from "./moderation.ts";

export const ProductSchema = z.enum([
  "scout",
  "media",
  "streambot",
  "tsmc",
  "bsk",
]);
export const StateSchema = z.enum([
  "needs-reply",
  "investigating",
  "waiting-on-customer",
  "resolved",
]);
export const PrioritySchema = z.enum(["low", "normal", "high"]);
export const KindSchema = z.enum(["question", "bug", "idea"]);
export const EnvironmentSchema = z.enum(["prod", "beta"]);
export const ChannelSchema = z.enum([
  "manual",
  "scout-discord",
  "scout-web",
  "github-issue",
  "media",
  "streambot-web",
  "minecraft",
  "bsk-web",
]);
export const QueueFilterSchema = z.enum([
  "drafts",
  "overdue",
  "delivery-problems",
]);
export const CaseIdSchema = z
  .string()
  .regex(/^SUP-[1-9]\d{0,9}$/u)
  .refine(
    (id) => Number(id.slice(4)) <= 2_147_483_647,
    "Case number is out of range",
  );
export const RequestIdSchema = z.string().regex(/^[\w-]{1,128}$/u);
export const RevisionSchema = z.number().int().positive().max(2_147_483_647);
export const BodySchema = z.string().trim().min(1).max(8000);
export const TrackerIdSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,15}-[1-9]\d{0,9}$/u);
const isoDate = z.iso.datetime();
const label = z.string().trim().min(1).max(120);
const contextField = z.string().trim().min(1).max(240);
const sourceKey = z.string().trim().min(1).max(256);

export const RequesterMediaContextSchema = z.object({
  mediaId: contextField.optional(),
  title: contextField.optional(),
  episode: contextField.optional(),
  category: contextField.optional(),
});

export const productContexts = {
  scout: z.strictObject({
    server: contextField.optional(),
    category: contextField.optional(),
  }),
  media: z.strictObject({
    ...RequesterMediaContextSchema.shape,
    position: contextField.optional(),
    diagnosticRef: contextField.optional(),
  }),
  streambot: z.strictObject({
    session: contextField.optional(),
    position: contextField.optional(),
  }),
  tsmc: z.strictObject({
    server: contextField.optional(),
    category: contextField.optional(),
    location: contextField.optional(),
    ticketNumber: contextField.optional(),
  }),
  bsk: z.strictObject({ lesson: contextField.optional() }),
};
function validProductContext(input: { product: Product; context: unknown }) {
  return productContexts[input.product].safeParse(input.context).success;
}
const contextError = { message: "Invalid product context", path: ["context"] };

const externalChannels = {
  scout: ["scout-discord", "scout-web", "github-issue"],
  media: ["media"],
  streambot: ["streambot-web"],
  tsmc: ["minecraft"],
  bsk: ["bsk-web"],
} satisfies Record<z.infer<typeof ProductSchema>, readonly string[]>;

const adapterScope = z.object({
  product: ProductSchema,
  environment: EnvironmentSchema,
  channel: ChannelSchema.exclude(["manual"]),
});
const scopeIsValid = ({ product, channel }: z.infer<typeof adapterScope>) =>
  externalChannels[product].some((allowed) => allowed === channel);
const scopeError = {
  message: "This channel is unavailable for the product",
  path: ["channel"],
};
export const AdapterScopeSchema = adapterScope.refine(scopeIsValid, scopeError);

const requesterScope = adapterScope.extend({ requesterId: sourceKey });
export const RequesterHistorySchema = requesterScope.refine(
  scopeIsValid,
  scopeError,
);
export const AdapterCaseSchema = requesterScope
  .extend({ id: CaseIdSchema })
  .refine(scopeIsValid, scopeError);
export const InboundSchema = adapterScope
  .extend({
    eventId: sourceKey,
    conversationId: sourceKey,
    caseId: CaseIdSchema.optional(),
    requesterId: sourceKey.nullable(),
    requester: label,
    author: label.optional(),
    title: label,
    body: BodySchema,
    kind: KindSchema.default("question"),
    context: z.record(z.string(), contextField).default({}),
  })
  .refine(scopeIsValid, scopeError)
  .refine(validProductContext, contextError)
  .superRefine(({ product, requesterId, caseId: target }, ctx) => {
    if (requesterId === null && product !== "bsk") {
      ctx.addIssue({
        code: "custom",
        message: "A verified requester is required for this product",
        path: ["requesterId"],
      });
    }
    if (requesterId === null && target !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Anonymous reports cannot specify a case",
        path: ["caseId"],
      });
    }
  });

export const DeliveryScopeSchema = AdapterScopeSchema;
export const DeliveryClaimSchema = adapterScope
  .extend({
    workerId: sourceKey,
    requestId: RequestIdSchema,
  })
  .refine(scopeIsValid, scopeError);
export const DeliveryCheckSchema = adapterScope
  .extend({
    product: z.literal("scout"),
    channel: z.literal("scout-discord"),
    id: z.uuid(),
    attemptId: z.uuid(),
    includeMute: z.literal(true).optional(),
  })
  .strict();
export const ScoutReplyDeliveryPermissionSchema = z.enum([
  "ready",
  "muted",
  "stale",
]);
export type ScoutReplyDeliveryPermission = z.infer<
  typeof ScoutReplyDeliveryPermissionSchema
>;
export const DeliveryUpdateSchema = adapterScope
  .extend({
    id: z.uuid(),
    attemptId: z.uuid(),
    state: z.enum(["delivered", "failed", "unknown"]),
    externalReceipt: sourceKey.optional(),
  })
  .refine(scopeIsValid, scopeError);

export const ListSchema = z.object({
  product: ProductSchema.optional(),
  environment: EnvironmentSchema.optional(),
  state: StateSchema.optional(),
  filter: QueueFilterSchema.optional(),
  search: z.string().trim().min(1).max(120).optional(),
  cursor: CaseIdSchema.optional(),
  limit: z.number().int().min(1).max(100).default(25),
});

export const CaseRefSchema = z.object({ id: CaseIdSchema });
export const WriteCaseSchema = CaseRefSchema.extend({
  expectedRevision: RevisionSchema,
  requestId: RequestIdSchema,
});
export const CreateSchema = z
  .object({
    product: ProductSchema,
    title: label,
    requester: label,
    body: BodySchema,
    kind: KindSchema.default("question"),
    context: z.record(z.string(), contextField).default({}),
    requestId: RequestIdSchema,
  })
  .refine(validProductContext, contextError);
export const ClaimSchema = WriteCaseSchema;
export const TriageSchema = WriteCaseSchema.extend({
  state: StateSchema.optional(),
  priority: PrioritySchema.optional(),
  kind: KindSchema.optional(),
  dueAt: isoDate.nullable().optional(),
}).refine(
  ({ state, priority, kind, dueAt }) =>
    state !== undefined ||
    priority !== undefined ||
    kind !== undefined ||
    dueAt !== undefined,
  "Specify a triage change",
);
export const NoteSchema = WriteCaseSchema.extend({ body: BodySchema });
export const EvidenceSchema = z.object({
  path: z.string().trim().min(1).max(500),
  revision: z.string().trim().min(1).max(100),
  summary: z.string().trim().min(1).max(500).optional(),
});
export const DraftSchema = WriteCaseSchema.extend({
  body: BodySchema,
  topic: label.optional(),
  evidence: z.array(EvidenceSchema).max(20).default([]),
});
export const ProductQuestionSchema = z
  .string()
  .trim()
  .min(12)
  .max(400)
  .refine(
    (question) => !/https?:\/\/|www\.|[@<>]|\b\d{17,20}\b/iu.test(question),
    "Use a general product question without links, mentions, or account IDs",
  );
export const DraftFromCodeSchema = z.strictObject({
  ...WriteCaseSchema.shape,
  question: ProductQuestionSchema,
});
export const DiscardDraftSchema = WriteCaseSchema;
export const SuggestLinkSchema = WriteCaseSchema.extend({
  trackerId: TrackerIdSchema,
});
export const LinkSchema = WriteCaseSchema.extend({
  trackerId: TrackerIdSchema.nullable(),
});
export const ApproveSchema = WriteCaseSchema.extend({ body: BodySchema });
export const WatchSchema = CaseRefSchema.extend({
  cursor: z.number().int().nonnegative().max(2_147_483_647).optional(),
});

export const DeliveryStateSchema = z.enum([
  "pending",
  "sending",
  "delivered",
  "failed",
  "unknown",
]);
export const CaseEventTypeSchema = z.enum([
  "created",
  "received",
  "claimed",
  "triaged",
  "noted",
  "drafted",
  "draft-discarded",
  "link-suggested",
  "linked",
  "approved",
  "delivery-updated",
]);

export type Product = z.infer<typeof ProductSchema>;
export type CaseState = z.infer<typeof StateSchema>;
export type CasePriority = z.infer<typeof PrioritySchema>;
export type CaseKind = z.infer<typeof KindSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
export type Channel = z.infer<typeof ChannelSchema>;
export type AdapterScope = z.infer<typeof AdapterScopeSchema>;
export type Inbound = z.infer<typeof InboundSchema>;
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;
export type CaseEventType = z.infer<typeof CaseEventTypeSchema>;
export type AgentPrincipal = {
  id: string;
  role: "agent";
  products: readonly Product[];
};
export type Principal = { id: string; role: "operator" } | AgentPrincipal;
export type DraftEvidence = z.infer<typeof EvidenceSchema>;

export type CaseSummary = {
  id: string;
  revision: number;
  product: Product;
  environment: Environment;
  channel: Channel;
  title: string | null;
  requester: string | null;
  state: CaseState;
  priority: CasePriority;
  kind: CaseKind;
  owner: string | null;
  trackerId: string | null;
  suggestedTrackerId: string | null;
  dueAt: string | null;
  hasDraft: boolean;
  deliveryProblem: boolean;
  updatedAt: string;
};

export type CaseDetail = CaseSummary & {
  moderation?: { title: SupportContentState; requester: SupportContentState };
  context: Record<string, string>;
  contextModeration?: Record<string, SupportContentState>;
  destination: { label: string; public: boolean } | null;
  messages: {
    id: string;
    kind: "inbound" | "note" | "reply";
    body: string;
    author: string;
    createdAt: string;
    delivery: DeliveryState | null;
    moderation?: SupportContentState;
    authorModeration?: SupportContentState;
    attachments?: { id: string; moderation: ScoutImageReviewState }[];
  }[];
  draft: {
    body: string;
    author: string;
    topic: string | null;
    evidence: DraftEvidence[];
    stale: boolean;
  } | null;
};

export type CaseCounts = {
  needsReply: number;
  draftsToReview: number;
  overdue: number;
  deliveryProblems: number;
  updatedAt: string;
};
export type CasePage = { items: CaseSummary[]; nextCursor: string | null };
export type WriteReceipt = { id: string; revision: number };
export type IngressResult = WriteReceipt | { deleted: true };
export type CaseEvents = {
  items: {
    cursor: number;
    revision: number;
    type: CaseEventType;
    createdAt: string;
  }[];
  nextCursor: number;
};

export const RequesterCaseSchema = z.object({
  id: CaseIdSchema,
  title: z.string(),
  state: StateSchema,
  createdAt: isoDate,
  updatedAt: isoDate,
  media: RequesterMediaContextSchema.optional(),
  messages: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["inbound", "reply"]),
      body: z.string(),
      author: z.string(),
      createdAt: isoDate,
    }),
  ),
});
export type RequesterCase = z.infer<typeof RequesterCaseSchema>;

export type DeliveryWork = {
  id: string;
  attemptId: string;
  caseId: string;
  body: string;
  conversationId: string;
  requesterId: string;
};

export function caseId(number: number): string {
  return `SUP-${number.toString()}`;
}

export function caseNumber(id: string): number {
  return Number(CaseIdSchema.parse(id).slice(4));
}
