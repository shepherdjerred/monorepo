import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  initialPromotionExecutionHealth,
  PromotionExecutionHealthSchema,
  recordPromotionExecutionOutcome,
} from "#shared/promotion/execution-health.ts";
import {
  StormNewsCopySchema,
  type StormNewsAssignment,
  type StormNewsReview,
  stormNewsOccurrenceId,
} from "#shared/promotion/news.ts";
import {
  promotionStore,
  type PromotionStore,
} from "#activities/promotion/store.ts";

const CycleSchema = z.strictObject({
  id: z.iso.date(),
  through: z.iso.datetime(),
  head: z.hash("sha1"),
  completed: z.boolean(),
});
export type StormNewsCycle = z.infer<typeof CycleSchema>;

const ReceiptSchema = z.strictObject({
  targetId: z.string(),
  url: z.url(),
});

const DraftSchema = z.strictObject({
  id: z.iso.date(),
  revision: z.hash("sha256"),
  head: z.hash("sha1"),
  through: z.iso.datetime(),
  reason: z.string(),
  updates: z.array(StormNewsCopySchema).min(1),
  decision: z.enum(["pending", "approved", "rejected"]),
  reviewedBy: z.string().min(1).optional(),
  approvedTargets: z.array(z.string()),
  receipts: z.array(ReceiptSchema),
});
export type StormNewsDraft = z.infer<typeof DraftSchema>;

const LedgerSchema = z.strictObject({
  cycles: z.array(CycleSchema),
  drafts: z.array(DraftSchema),
  health: PromotionExecutionHealthSchema,
});
type Ledger = z.infer<typeof LedgerSchema>;
const key = "news/v1.json";

function draftRevision(
  draft: Pick<StormNewsDraft, "id" | "head" | "through" | "reason" | "updates">,
) {
  const { id, head, through, reason, updates } = draft;
  return createHash("sha256")
    .update(JSON.stringify({ id, head, through, reason, updates }))
    .digest("hex");
}

function emptyLedger(): Ledger {
  return { cycles: [], drafts: [], health: initialPromotionExecutionHealth };
}

export async function readStormNewsLedger(store = promotionStore()) {
  const current = await store.read(key, LedgerSchema);
  return current?.value ?? emptyLedger();
}

export async function updateStormNewsLedger(
  update: (ledger: Ledger) => void,
  store: PromotionStore = promotionStore(),
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.read(key, LedgerSchema);
    const next = current?.value ?? emptyLedger();
    update(next);
    if (await store.put(key, LedgerSchema.parse(next), current?.etag))
      return next;
  }
  throw new Error("Concurrent Storm news update did not settle");
}

export async function reviewStormNews(
  input: StormNewsReview,
  store = promotionStore(),
  operator?: string,
): Promise<Ledger["drafts"] | Ledger["health"]> {
  if (input.action === "list" || input.action === "show") {
    const { drafts } = await readStormNewsLedger(store);
    if (input.action === "list") return drafts.toReversed();
    const draft = drafts.find((item) => item.id === input.id);
    if (draft === undefined) throw new Error("Storm news draft not found");
    return [draft];
  }
  if (input.action === "resume-scan") {
    const result = await updateStormNewsLedger((ledger) => {
      ledger.health = initialPromotionExecutionHealth;
    }, store);
    return result.health;
  }
  const result = await updateStormNewsLedger((ledger) => {
    const draft = ledger.drafts.find((item) => item.id === input.id);
    if (draft?.revision !== input.revision)
      throw new Error("Storm news revision changed or does not exist");
    if (input.action === "revise") {
      const update = draft.updates.find(
        ({ targetId }) => targetId === input.targetId,
      );
      const title = input.title === undefined ? update?.title : input.title;
      if (
        update === undefined ||
        title === undefined ||
        draft.decision !== "pending" ||
        (update.targetId === "topg") !== (title !== null)
      )
        throw new Error(
          "Only a pending draft's exact target copy can be revised",
        );
      update.title = title;
      update.body = input.body;
      draft.revision = draftRevision(draft);
      return;
    }
    const selected = input.action === "approve" ? input.targetIds : [];
    const decision = input.action === "approve" ? "approved" : "rejected";
    if (
      new Set(selected).size !== selected.length ||
      selected.some(
        (targetId) =>
          !draft.updates.some((update) => update.targetId === targetId),
      )
    )
      throw new Error("Approval must select distinct targets in this draft");
    if (draft.decision !== "pending") {
      if (
        draft.decision !== decision ||
        draft.approvedTargets.length !== selected.length ||
        selected.some((targetId) => !draft.approvedTargets.includes(targetId))
      )
        throw new Error("Storm news draft already has a different decision");
      return;
    }
    draft.decision = decision;
    if (operator !== undefined) draft.reviewedBy = operator;
    draft.approvedTargets = selected;
  }, store);
  return result.drafts.filter((draft) => draft.id === input.id);
}

export async function readApprovedStormNews(
  assignment: StormNewsAssignment,
  targetId: string,
  store = promotionStore(),
): Promise<{ body: string; title?: string }> {
  const { draftId, revision, occurrenceId } = assignment;
  const { drafts } = await readStormNewsLedger(store);
  const draft = drafts.find((item) => item.id === draftId);
  const update = draft?.updates.find((item) => item.targetId === targetId);
  if (
    update === undefined ||
    occurrenceId !== stormNewsOccurrenceId(draftId, revision, targetId) ||
    draft?.revision !== revision ||
    draft.decision !== "approved" ||
    !draft.approvedTargets.includes(targetId)
  )
    throw new Error("Storm news assignment does not match an approved draft");
  return {
    body: update.body,
    ...(update.title === null ? {} : { title: update.title }),
  };
}

export async function storeStormNewsScan(
  input: {
    cycle: StormNewsCycle;
    updates: z.infer<typeof StormNewsCopySchema>[];
    reason: string;
    occurrenceId: string;
    at: string;
  },
  store = promotionStore(),
) {
  const { cycle, occurrenceId, at } = input;
  await updateStormNewsLedger((ledger) => {
    const current = ledger.cycles.find((item) => item.id === cycle.id);
    if (current?.head !== cycle.head)
      throw new Error("Storm news scan lost its pinned cycle");
    if (current.completed) return;
    const seen = new Set(
      ledger.drafts.flatMap((draft) =>
        draft.updates.flatMap((update) => update.commits),
      ),
    );
    if (
      input.updates.some((update) =>
        update.commits.some((commit) => seen.has(commit)),
      )
    )
      throw new Error("Storm news scan overlaps a concurrent draft");
    if (input.updates.length > 0) {
      const review = {
        id: cycle.id,
        head: cycle.head,
        through: cycle.through,
        reason: input.reason,
        updates: input.updates,
      };
      ledger.drafts.push({
        ...review,
        revision: draftRevision(review),
        decision: "pending",
        approvedTargets: [],
        receipts: [],
      });
    }
    current.completed = true;
    ledger.health = recordPromotionExecutionOutcome(ledger.health, {
      occurrenceId,
      outcome: "success",
      at,
    });
  }, store);
}
