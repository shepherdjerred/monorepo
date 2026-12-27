import { createHash } from "node:crypto";
import {
  assertPromotionTaskReceipt,
  type RedditCommentReceipt,
} from "./task-receipt.ts";
import {
  assertPromotionUrl,
  promotionDispatchAt,
  type PromotionObservation,
  type PromotionRunInput,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import {
  assertPromotionOwnership,
  readPromotionState,
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";

import {
  PromotionTaskDraftSchema,
  type PromotionTaskResult,
} from "./task-contract.ts";
import {
  promotionObservationText,
  promotionObservationQuote,
} from "./observation.ts";

type ReceiptPage = {
  url: string;
  text: string;
  screenshotKey: string;
  publishedAt?: string | null;
  redditComment?: RedditCommentReceipt;
  removed?: boolean;
};

const redditPostId = (url: string) =>
  /^\/r\/\w+\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(new URL(url).pathname)?.[1];

/** Checkpoints execution effects and rechecks the caller's saved schedule. */
export class PromotionTaskJournal {
  readonly observations: PromotionObservation[] = [];
  private started = false;
  private uncertainTransport = false;
  private nativeCooldown = false;
  private newsBaseline: PromotionObservation[] | undefined;

  observeNativeCooldown(): void {
    this.nativeCooldown = true;
  }

  normalizeNativeCooldown(result: PromotionTaskResult): void {
    if (
      this.nativeCooldown &&
      !result.performedAction &&
      result.receipt === null &&
      result.status === "blocked"
    ) {
      result.status = "deferred";
      result.nativeCooldownObserved = true;
    }
  }
  private readonly fields = new Map<string, string>();
  constructor(
    private readonly input: {
      target: PromotionTarget;
      occurrenceId: string;
      newsAssignmentId?: string;
      mode: PromotionRunInput["mode"];
      store: PromotionStore;
      enabled: () => Promise<boolean>;
      beforeMutation?: () => Promise<void>;
      now: () => number;
      /** Reads the receipt page, or the given Reddit post, for settlement. */
      capture: (post?: { url: string; quote: string }) => Promise<ReceiptPage>;
    },
  ) {}

  observe(page: {
    url: string;
    text: string;
  }): PromotionObservation & { reference: string } {
    assertPromotionUrl(this.input.target, page.url);
    const observation = {
      url: page.url,
      text: page.text,
      id: crypto.randomUUID(),
      capturedAt: new Date(this.input.now()).toISOString(),
    };
    this.observations.push(observation);
    return {
      ...observation,
      reference: `o${String(this.observations.length)}`,
    };
  }

  resolveDraft(raw: unknown): PromotionTaskResult {
    const draft = PromotionTaskDraftSchema.parse(raw);
    const evidence = draft.evidence.map(({ observationId, ref }) => {
      const page = this.observations[Number(observationId.slice(1)) - 1];
      if (page === undefined)
        throw new Error("Evidence observation does not belong to this run");
      return {
        url: page.url,
        quote: promotionObservationQuote(page.text, ref),
      };
    });
    let receipt: PromotionTaskResult["receipt"] = null;
    if (draft.receipt !== null) {
      const selected = draft.receipt;
      const page =
        this.observations[Number(selected.observationId.slice(1)) - 1];
      if (page === undefined)
        throw new Error("Receipt observation does not belong to this run");
      receipt = {
        status: selected.status,
        url: page.url,
        quote: promotionObservationQuote(page.text, selected.ref),
        occurrenceId: null,
      };
    }
    return { ...draft, evidence, receipt };
  }

  mutationFailed(): void {
    this.uncertainTransport = true;
  }

  async beforeMutation(field?: { key: string; text: string }): Promise<void> {
    const {
      mode,
      enabled,
      store,
      target,
      occurrenceId,
      now,
      newsAssignmentId,
    } = this.input;
    if (mode !== "run")
      throw new Error("Read-only mode cannot change a promotion");
    if (this.uncertainTransport)
      throw new Error(
        "Previous browser mutation is uncertain; inspect instead of writing again",
      );
    if (!(await enabled())) throw new Error("Promotion publishing is disabled");
    await this.input.beforeMutation?.();
    if (field !== undefined) {
      if (newsAssignmentId !== undefined)
        this.newsBaseline ??= structuredClone(this.observations);
      this.fields.set(field.key, field.text);
    }
    const content = [...this.fields.values()].join("\n");
    const contentHash = createHash("sha256").update(content).digest("hex");
    const contentExcerpt =
      content === ""
        ? null
        : content.slice(0, newsAssignmentId === undefined ? 1000 : 6000);
    await updatePromotionState(store, target.id, (state) => {
      assertPromotionOwnership(state, occurrenceId);
      if (
        newsAssignmentId !== undefined &&
        state.attempts.some(
          (item) =>
            item.newsAssignmentId === newsAssignmentId &&
            item.occurrenceId !== occurrenceId &&
            item.status !== "no-action",
        )
      )
        throw new Error("Approved news already has a submission checkpoint");
      if (
        !this.started &&
        state.attempts.some((item) => item.occurrenceId === occurrenceId)
      )
        throw new Error(
          "This occurrence already has an effect checkpoint; reconcile it instead of replaying",
        );
      if (
        state.paused ||
        state.attempts.some(
          (item) =>
            item.status === "uncertain" && item.occurrenceId !== occurrenceId,
        )
      )
        throw new Error("Target paused or a prior effect needs reconciliation");
      if (now() < promotionDispatchAt(target, state, occurrenceId))
        throw new Error("Stored cooldown has not expired");
      // Filling a composer cannot publish. Click/Enter checkpoints separately,
      // including controls whose default form behavior unexpectedly submits.
      if (field !== undefined && !this.started) return state;
      if (this.started)
        return {
          ...state,
          attempts: state.attempts.map((item) =>
            item.occurrenceId === occurrenceId
              ? {
                  ...item,
                  contentHash,
                  contentExcerpt,
                  // A navigation click may checkpoint before the owner page loads.
                  // Capture new URLs before their first mutation; never replace a
                  // URL's original baseline with its post-action confirmation.
                  beforeSubmission: [
                    ...item.beforeSubmission,
                    ...structuredClone(
                      this.observations.filter(
                        (page) =>
                          !item.beforeSubmission.some(
                            (before) => before.url === page.url,
                          ),
                      ),
                    ),
                  ],
                }
              : item,
          ),
        };
      return {
        ...state,
        attempts: [
          ...state.attempts,
          {
            occurrenceId,
            ...(newsAssignmentId === undefined ? {} : { newsAssignmentId }),
            attemptedAt: new Date(now()).toISOString(),
            settledAt: null,
            status: "uncertain",
            receiptUrl: null,
            evidenceKey: null,
            contentHash,
            contentExcerpt,
            beforeSubmission: structuredClone(
              this.newsBaseline ?? this.observations,
            ),
          },
        ],
      };
    });
    if (field === undefined) this.started = true;
  }

  /**
   * The agent only has to reach the new post. The post's public page decides
   * whether Reddit kept or removed it, whatever the agent called the result.
   */
  private async settleRedditPost(
    result: PromotionTaskResult,
  ): Promise<ReceiptPage | undefined> {
    const { mode, target, store, occurrenceId } = this.input;
    if (
      mode === "preview" ||
      target.account !== "reddit" ||
      target.action !== "repost"
    )
      return;
    const state = await readPromotionState(store, target.id);
    const pending = state.attempts.find(
      (item) =>
        item.status === "uncertain" &&
        (mode === "reconcile" || item.occurrenceId === occurrenceId),
    );
    const quote = pending?.contentExcerpt?.split("\n")[0]?.trim();
    if (quote === undefined || quote === "") return;
    const seen = this.observations.findLast(
      (page) =>
        redditPostId(page.url) !== undefined &&
        promotionObservationText(page.text).includes(quote),
    );
    if (seen === undefined) return;
    const page = await this.input.capture({ url: seen.url, quote });
    if (redditPostId(page.url) !== redditPostId(seen.url))
      throw new Error("Reddit opened a different post than the one submitted");
    const removed = page.removed === true;
    result.receipt = {
      status: removed ? "filtered" : "verified",
      url: page.url,
      quote,
      occurrenceId: null,
    };
    result.status = removed ? "blocked" : "verified";
    if (removed) result.summary = "Reddit removed this post after it was sent";
    result.performedAction = true;
    return page;
  }

  private async receiptKey(
    receipt: PromotionTaskResult["receipt"],
    resolving: string,
    settled: ReceiptPage | undefined,
  ): Promise<string | null> {
    if (receipt === null) return null;
    const { target, store } = this.input;
    assertPromotionUrl(target, receipt.url);
    const state = await readPromotionState(store, target.id);
    const pending = state.attempts.find(
      (item) => item.occurrenceId === resolving && item.status === "uncertain",
    );
    if (pending === undefined)
      throw new Error("Receipt does not match an uncertain attempt");
    const page = settled ?? (await this.input.capture());
    assertPromotionTaskReceipt({ target, pending, receipt, page });
    return page.screenshotKey;
  }

  private assertPreviewEvidence(result: PromotionTaskResult): void {
    if (result.status !== "preview") return;
    if (result.evidence.length === 0)
      throw new Error("Prepared preview needs captured live evidence");
    for (const evidence of result.evidence) {
      const captured = this.observations.some(
        (page) =>
          page.url === evidence.url &&
          promotionObservationText(page.text).includes(evidence.quote),
      );
      if (!captured)
        throw new Error(
          `Preview quote is absent from live browser evidence at ${evidence.url}`,
        );
    }
  }

  private async bindReceiptOccurrence(
    result: PromotionTaskResult,
  ): Promise<void> {
    if (result.receipt === null) return;
    if (this.input.mode !== "reconcile") {
      result.receipt.occurrenceId = this.input.occurrenceId;
      return;
    }
    const state = await readPromotionState(
      this.input.store,
      this.input.target.id,
    );
    const pending = state.attempts.filter(
      (attempt) => attempt.status === "uncertain",
    );
    if (pending.length !== 1)
      throw new Error(
        "Reconciliation requires exactly one uncertain attempt for the assigned target",
      );
    const original = pending[0];
    if (original === undefined)
      throw new Error("Original uncertain attempt disappeared");
    result.receipt.occurrenceId = original.occurrenceId;
    result.performedAction = false;
  }

  async finish(result: PromotionTaskResult): Promise<void> {
    const { mode, store, target, occurrenceId, now } = this.input;
    if (
      mode === "preview" &&
      (result.performedAction ||
        result.receipt !== null ||
        result.status === "verified")
    )
      throw new Error("Preview cannot claim a publication or settle a receipt");
    const settled = await this.settleRedditPost(result);
    await this.bindReceiptOccurrence(result);
    const receipt = result.receipt;
    if (
      result.status === "verified" &&
      (receipt?.status !== "verified" ||
        (mode !== "reconcile" && !result.performedAction))
    )
      throw new Error("Verified result requires a remote receipt");
    this.assertPreviewEvidence(result);
    const resolving = receipt?.occurrenceId ?? occurrenceId;
    const screenshotKey = await this.receiptKey(receipt, resolving, settled);
    if (mode === "reconcile" && receipt === null) return;
    await updatePromotionState(store, target.id, (state) => {
      assertPromotionOwnership(state, occurrenceId);
      const next = result.nextEligibleAt;
      if (
        result.status === "deferred" &&
        !this.nativeCooldown &&
        (next === null || Date.parse(next) <= now())
      )
        throw new Error("Site cooldown needs a future deadline");
      const reported =
        next === null ? 0 : Date.parse(next) + state.bufferSeconds * 1000;
      const stored =
        state.nextEligibleAt === null ? 0 : Date.parse(state.nextEligibleAt);
      const latest = Math.max(reported, stored);
      const deadline = latest === 0 ? null : new Date(latest).toISOString();
      return {
        ...state,
        checkedAt: new Date(now()).toISOString(),
        nextEligibleAt: deadline,
        attempts: state.attempts.map((item) => {
          if (item.occurrenceId !== resolving || item.status !== "uncertain")
            return item;
          if (
            receipt === null &&
            (result.performedAction || this.uncertainTransport)
          )
            return item;
          return {
            ...item,
            settledAt: new Date(now()).toISOString(),
            status: receipt?.status ?? "no-action",
            receiptUrl: receipt?.url ?? null,
            evidenceKey: screenshotKey,
          };
        }),
      };
    });
  }
}
