import type { Prisma } from "#prisma/client.ts";
import {
  contentState,
  maskSummary,
  textFingerprint,
} from "./moderation-projection.ts";
import {
  caseId,
  ChannelSchema,
  DeliveryStateSchema,
  DraftSchema,
  EnvironmentSchema,
  KindSchema,
  PrioritySchema,
  productContexts,
  ProductSchema,
  RequesterMediaContextSchema,
  StateSchema,
  type CaseDetail,
  type CaseSummary,
  type Principal,
  type RequesterCase,
} from "@shepherdjerred/ops-model/support/contract.ts";
import type {
  ScoutImageReviewState,
  SupportContentState,
} from "@shepherdjerred/ops-model/support/moderation.ts";

export const caseSummarySelect = {
  number: true,
  revision: true,
  product: true,
  environment: true,
  channel: true,
  title: true,
  requester: true,
  kind: true,
  state: true,
  priority: true,
  owner: true,
  trackerId: true,
  suggestedTrackerId: true,
  dueAt: true,
  updatedAt: true,
  draft: { select: { caseNumber: true } },
  deliveryProblem: true,
} satisfies Prisma.SupportCaseSelect;

// Select the same fields as the metadata projection can return. The database
// need never hand an agent's request a private subject or requester name.
export const agentSummarySelect = {
  ...caseSummarySelect,
  title: false,
  requester: false,
} satisfies Prisma.SupportCaseSelect;

type SummaryRow = Prisma.SupportCaseGetPayload<{
  select: typeof agentSummarySelect;
}> & {
  title?: string;
  requester?: string;
};

export function summarize(row: SummaryRow): CaseSummary {
  return {
    id: caseId(row.number),
    revision: row.revision,
    product: ProductSchema.parse(row.product),
    environment: EnvironmentSchema.parse(row.environment),
    channel: ChannelSchema.parse(row.channel),
    title: row.title ?? null,
    requester: row.requester ?? null,
    state: StateSchema.parse(row.state),
    priority: PrioritySchema.parse(row.priority),
    kind: KindSchema.parse(row.kind),
    owner: row.owner,
    trackerId: row.trackerId,
    suggestedTrackerId: row.suggestedTrackerId,
    dueAt: row.dueAt?.toISOString() ?? null,
    hasDraft: row.draft !== null,
    deliveryProblem: row.deliveryProblem,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const caseHistorySelect = {
  number: true,
  product: true,
  context: true,
  title: true,
  state: true,
  createdAt: true,
  updatedAt: true,
  messages: {
    where: { kind: { in: ["inbound", "reply"] } },
    select: { id: true, kind: true, body: true, author: true, createdAt: true },
    orderBy: { sequence: "asc" },
  },
} satisfies Prisma.SupportCaseSelect;

type HistoryRow = Prisma.SupportCaseGetPayload<{
  select: typeof caseHistorySelect;
}>;

export function requesterHistory(row: HistoryRow): RequesterCase {
  return {
    id: caseId(row.number),
    title: row.title,
    state: StateSchema.parse(row.state),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(row.product === "media"
      ? { media: RequesterMediaContextSchema.parse(row.context) }
      : {}),
    messages: row.messages.map((message) => {
      const { kind } = message;
      if (kind !== "inbound" && kind !== "reply") {
        throw new Error("Unexpected message in requester history");
      }
      return { ...message, kind, createdAt: message.createdAt.toISOString() };
    }),
  };
}

const destinations = {
  manual: "Manual intake",
  "scout-discord": "Scout web and Discord DM",
  "scout-web": "Scout web",
  "github-issue": "Public GitHub issue",
  media: "Media member history",
  "streambot-web": "Streambot web remote",
  minecraft: "Minecraft ticket",
  "bsk-web": "Better Skill Capped web",
} satisfies Record<CaseSummary["channel"], string>;

export const operatorDetail = {
  draft: true,
  moderation: true,
  messages: {
    include: {
      delivery: { select: { state: true } },
      scoutAttachments: { select: { id: true, digest: true, state: true } },
    },
    orderBy: { sequence: "asc" },
  },
} satisfies Prisma.SupportCaseInclude;
type DetailRow = Prisma.SupportCaseGetPayload<{
  include: typeof operatorDetail;
}>;

function attachmentState(
  file: DetailRow["messages"][number]["scoutAttachments"][number],
  check: ReadonlyMap<string, DetailRow["moderation"][number]>,
): ScoutImageReviewState {
  if (file.state === "FAILED") return "archive-unavailable";
  if (file.digest === null || file.state !== "STORED") return "pending";
  return contentState(check.get(`scout-image:${file.id}`), file.digest);
}

export function detail(row: DetailRow, moderated: boolean): CaseDetail {
  const summary = moderated
    ? maskSummary(summarize(row), row.moderation)
    : summarize(row);
  const { channel, product } = summary;
  const check = new Map(
    row.moderation.map((entry) => [entry.sourceKey, entry]),
  );
  const state = (key: string, text: string) =>
    contentState(check.get(key), textFingerprint(text));
  const context: Record<string, string> = {};
  const contextModeration: Record<string, SupportContentState> = {};
  for (const [key, value] of Object.entries(
    productContexts[product].parse(row.context),
  )) {
    if (value === undefined) continue;
    const verdict =
      moderated && key !== "diagnosticRef"
        ? state(`context:${key}`, value)
        : "cleared";
    if (verdict === "cleared") context[key] = value;
    else contextModeration[key] = verdict;
  }
  return {
    ...summary,
    context,
    ...(moderated ? { contextModeration } : {}),
    destination:
      row.requesterId === null
        ? null
        : {
            label:
              channel === "github-issue" || channel === "minecraft"
                ? `${destinations[channel]} · ${row.conversationId}`
                : destinations[channel],
            public: channel === "github-issue",
          },
    messages: row.messages.map(
      ({ id, kind, author, body, createdAt, delivery, scoutAttachments }) => {
        if (kind !== "inbound" && kind !== "note" && kind !== "reply") {
          throw new Error("Unexpected Support message kind");
        }
        const inbound = moderated && kind === "inbound";
        const moderation =
          inbound && body !== "" ? state(`message:${id}`, body) : "cleared";
        const authorModeration = inbound
          ? state(`author:${id}`, author)
          : "cleared";
        return {
          id,
          kind,
          author: authorModeration === "cleared" ? author : "Requester",
          body: moderation === "cleared" ? body : "",
          ...(inbound ? { moderation, authorModeration } : {}),
          ...(!moderated || scoutAttachments.length === 0
            ? {}
            : {
                attachments: scoutAttachments.map((file) => ({
                  id: file.id,
                  moderation: attachmentState(file, check),
                })),
              }),
          createdAt: createdAt.toISOString(),
          delivery:
            delivery === null
              ? null
              : DeliveryStateSchema.parse(delivery.state),
        };
      },
    ),
    draft:
      row.draft === null
        ? null
        : {
            body: row.draft.body,
            author: row.draft.author,
            topic: row.draft.topic,
            evidence: DraftSchema.shape.evidence.parse(row.draft.evidence),
            stale: row.draft.basedOnInboundRevision < row.lastInboundRevision,
          },
  };
}

export function caseScope(actor: Principal): Prisma.SupportCaseWhereInput {
  return actor.role === "operator"
    ? {}
    : { product: { in: [...actor.products] } };
}
