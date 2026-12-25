import type { PromotionTarget } from "#shared/promotion/model.ts";
import { assertPromotionUrl } from "#shared/promotion/model.ts";
import type { PromotionBrowser } from "#activities/promotion/browser.ts";
import type { AccessibleNode } from "#activities/promotion/access/browser-snapshot.ts";
import type { PromotionTaskJournal } from "./task.ts";
import {
  promotionObservationIsDialogOnly,
  promotionObservationText,
} from "./observation.ts";

export function isPublicNewsPlacement(target: PromotionTarget, url: string) {
  const expected = new URL(target.url);
  const actual = assertPromotionUrl(target, url);
  return (
    actual.hostname.replace(/^www\./, "") ===
      expected.hostname.replace(/^www\./, "") &&
    actual.pathname.replace(/\/$/, "") === expected.pathname.replace(/\/$/, "")
  );
}

const approvedListingField = /\b(?:description|about(?: this)? server)\b/i;

export class PromotionNewsControls {
  private stagedAt: string | undefined;
  private titleStagedAt: string | undefined;
  private submitted = false;

  constructor(
    private readonly input: {
      browser: PromotionBrowser;
      journal: PromotionTaskJournal;
      target: PromotionTarget;
      body: string;
      title?: string;
    },
  ) {}

  async action(input: {
    kind: string;
    ref?: string | undefined;
    text?: string | undefined;
    submit?: boolean | undefined;
  }): Promise<unknown> {
    const { browser } = this.input;
    const { ref, text } = input;
    if (ref === undefined || this.submitted)
      throw new Error("News requires the observed editor and one submission");
    const control = await browser.accessibleControl(ref);
    const url = await browser.currentUrl();
    return text !== undefined &&
      input.kind === "fill" &&
      control.role === "textbox"
      ? await this.stage(ref, text, control, url)
      : await this.submit(ref, input, control, url);
  }

  private async stage(
    ref: string,
    text: string,
    control: AccessibleNode,
    url: string,
  ) {
    const { browser, journal, target, body, title } = this.input;
    if (
      text === body &&
      (control.tag?.toLowerCase() === "textarea" ||
        (await browser.attribute(ref, "contenteditable")) === "true")
    ) {
      if (this.stagedAt !== undefined)
        throw new Error("The approved news body is already staged");
      this.assertPublicBaseline();
      const value =
        target.action === "edit" ? await this.appendToListing(ref) : body;
      await journal.beforeMutation({ key: "news-body", text: body });
      const result = await browser.action({ kind: "fill", ref, text: value });
      this.stagedAt = url;
      return result;
    }
    if (
      title !== undefined &&
      text === title &&
      this.titleStagedAt === undefined &&
      target.action === "news" &&
      /\b(?:subject|title)\b/i.test(control.name ?? "")
    ) {
      this.assertPublicBaseline();
      await journal.beforeMutation({ key: "news-title", text: title });
      const result = await browser.action({ kind: "fill", ref, text: title });
      this.titleStagedAt = url;
      return result;
    }
    throw new Error("Only the approved news body and title may be entered");
  }

  private async submit(
    ref: string,
    input: { kind: string; submit?: boolean | undefined },
    control: AccessibleNode,
    url: string,
  ) {
    const { browser, journal, title } = this.input;
    if (
      input.kind !== "click" ||
      input.submit !== true ||
      this.stagedAt !== url ||
      (title !== undefined && this.titleStagedAt !== url) ||
      control.role !== "button" ||
      !/\b(?:save|post|reply|submit|publish|update)\b/i.test(
        control.name ?? "",
      ) ||
      /\b(?:delete|remove|preview|cancel|draft|bump)\b/i.test(
        control.name ?? "",
      )
    )
      throw new Error(
        "Only the approved news body and its observed submit control may change",
      );
    await journal.beforeMutation();
    this.submitted = true;
    journal.mutationFailed();
    return await browser.action({ kind: "click", ref, submit: true });
  }

  private assertPublicBaseline() {
    const { target, body, journal } = this.input;
    const canonical = journal.observations.filter(
      (item) =>
        isPublicNewsPlacement(target, item.url) &&
        !promotionObservationIsDialogOnly(item.text),
    );
    if (canonical.length === 0)
      throw new Error(
        "Read and snapshot the public placement before using its editor",
      );
    const firstLine = body.split("\n")[0]?.trim();
    if (
      firstLine === undefined ||
      firstLine === "" ||
      canonical.some((page) =>
        promotionObservationText(page.text).includes(firstLine),
      )
    )
      throw new Error("The approved update is blank or already visible");
  }

  private async appendToListing(ref: string): Promise<string> {
    const { browser, body } = this.input;
    const control = await browser.accessibleControl(ref);
    const [name, id] = await Promise.all([
      browser.attribute(ref, "name"),
      browser.attribute(ref, "id"),
    ]);
    if (
      control.tag?.toLowerCase() !== "textarea" ||
      !approvedListingField.test([control.name, name, id].join(" ")) ||
      (name === null && id === null)
    )
      throw new Error("Select the existing server description textarea");
    const previous = await browser.listingDescription({ name, id });
    if (previous.includes(body))
      throw new Error(
        "The approved update is already in the listing description",
      );
    return previous.length === 0 ? body : `${previous}\n\n${body}`;
  }
}
