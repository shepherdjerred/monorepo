import { BuiltByBitThreadUrlSchema } from "@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts";
import type { PromotionBrowser } from "#activities/promotion/browser.ts";
import type { PromotionTaskJournal } from "./task.ts";
import type { PromotionTaskResult } from "./task-contract.ts";

const bumpConfirmation = "Thread Bumped";
const CONFIRMATION_CAPTURES = 10;
type PairedReceipt = Awaited<ReturnType<PromotionBrowser["pairedReceipt"]>>;

function threadHeading(page: PairedReceipt): string {
  const headings = page.nodes.filter(
    (node) => node.role === "heading" && node.tag === "h1",
  );
  const title = headings[0]?.name;
  if (title === undefined || title === "" || headings.length !== 1)
    throw new Error(
      "BuiltByBit native bump requires one showcase thread heading",
    );
  return title;
}

function assertFreshReadback(
  baseline: PairedReceipt,
  pair: PairedReceipt,
): void {
  const start = Date.parse(baseline.capturedAt);
  const end = Date.parse(pair.capturedAt);
  if (
    pair.url !== baseline.url ||
    pair.frameId !== baseline.frameId ||
    pair.loaderId !== baseline.loaderId ||
    end <= start ||
    end < start + baseline.captureDurationMs
  )
    throw new Error(
      "BuiltByBit confirmation is from a different page or stale capture",
    );
}

export type BuiltByBitNativeReceipt = {
  url: string;
  text: string;
  screenshotKey: string;
};

/** Stores one fresh paired proof beside the ordinary effect checkpoint. */
export class BuiltByBitNativeBump {
  private receipt: BuiltByBitNativeReceipt | undefined;
  private dispatched = false;

  constructor(
    private readonly input: {
      browser: Pick<PromotionBrowser, "attribute" | "pairedReceipt">;
      journal: Pick<PromotionTaskJournal, "observe" | "mutationFailed">;
      saveEvidence: (image: Uint8Array) => Promise<string>;
      pause?: () => Promise<void>;
    },
  ) {}

  async click(ref: string, click: () => Promise<unknown>) {
    if (this.dispatched)
      throw new Error("BuiltByBit bump was already dispatched");
    const { browser, journal } = this.input;
    const baseline = await browser.pairedReceipt();
    BuiltByBitThreadUrlSchema.parse(baseline.url);
    const title = threadHeading(baseline);
    const { nodes } = baseline;
    const controls = nodes.filter(
      (node) =>
        node.ref === ref || (node.role === "link" && node.name === "Bump"),
    );
    const [control] = controls;
    if (
      control?.ref !== ref ||
      control.role !== "link" ||
      control.tag !== "a" ||
      control.name !== "Bump" ||
      controls.length !== 1 ||
      nodes.some((node) => node.name === bumpConfirmation)
    )
      throw new Error(
        "BuiltByBit native bump requires one fresh Bump control and no existing confirmation",
      );

    const href = await browser.attribute(ref, "href");
    if (
      href === null ||
      new URL(href, baseline.url).href !== new URL("bump", baseline.url).href
    )
      throw new Error(
        "BuiltByBit Bump control does not point to the assigned thread's bump",
      );

    journal.observe(baseline);
    this.dispatched = true;
    const result = await click();
    // Once the native click returns it may have published. Block any second mutation.
    journal.mutationFailed();
    const { pair, confirmations } = await this.readback(baseline, title);
    const [confirmation] = confirmations;
    if (confirmation === undefined) return result;
    if (
      confirmations.length !== 1 ||
      confirmation.role !== "StaticText" ||
      confirmation.depth !== 5 ||
      (confirmation.tag !== undefined && confirmation.tag !== null)
    )
      throw new Error("BuiltByBit native bump confirmation is ambiguous");

    const { url, text } = pair;
    this.receipt = {
      url,
      text,
      screenshotKey: await this.input.saveEvidence(pair.bytes),
    };
    const observation = journal.observe(pair);
    return {
      result,
      nativeReceipt: {
        observationId: observation.reference,
        ref: confirmation.ref,
      },
    };
  }

  /** The site shows its confirmation a moment after the click returns. */
  private async readback(baseline: PairedReceipt, title: string) {
    const pause = this.input.pause ?? (() => Bun.sleep(500));
    for (let capture = 1; ; capture++) {
      const pair = await this.input.browser.pairedReceipt();
      assertFreshReadback(baseline, pair);
      if (threadHeading(pair) !== title)
        throw new Error(
          "BuiltByBit showcase thread heading changed during the bump",
        );
      const confirmations = pair.nodes.filter(
        (node) => node.name === bumpConfirmation,
      );
      if (capture === CONFIRMATION_CAPTURES || confirmations.length > 0)
        return { pair, confirmations };
      await pause();
    }
  }

  confirm(result: PromotionTaskResult): BuiltByBitNativeReceipt | undefined {
    if (this.receipt === undefined) return undefined;
    result.status = "verified";
    result.performedAction = true;
    result.nextEligibleAt = null;
    result.summary = "BuiltByBit confirmed the native bump: Thread Bumped.";
    result.receipt = {
      status: "verified",
      url: this.receipt.url,
      quote: bumpConfirmation,
      occurrenceId: null,
    };
    return this.receipt;
  }
}
