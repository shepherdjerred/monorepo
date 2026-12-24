import { z } from "zod/v4";
import type { PromotionBrowser } from "#activities/promotion/browser.ts";
import { PromotionControlError } from "#activities/promotion/control-error.ts";
import type { PromotionTaskJournal } from "#activities/promotion/publication/task.ts";
import { isRedditStandaloneComposerUrl } from "#activities/promotion/reddit-discovery/browser-scripts.ts";
import {
  outcomeMayBeElsewhere,
  type PromotionActionResult,
} from "./action-result.ts";
import { PromotionBrowserHttpError } from "./browser-http-error.ts";
import { writeRedditPostBody } from "./reddit-editor.ts";

const FocusedControlSchema = z.object({
  tag: z.string(),
  type: z.string().nullable(),
  role: z.string().nullable(),
  name: z.string(),
  inPicker: z.boolean(),
});
type FocusedControl = z.infer<typeof FocusedControlSchema>;

type Action = {
  kind: string;
  ref?: string | undefined;
  selector?: string | undefined;
  text?: string | undefined;
  value?: string | undefined;
  key?: string | undefined;
  submit?: boolean | undefined;
  waitNav?: boolean | undefined;
  credential?: string | undefined;
};
type Handled = { handled: false } | { handled: true; result: unknown };

const MOVE_KEYS = new Set([
  "Tab",
  "Shift+Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Escape",
]);
const CHOICE_ROLES = new Set(["radio", "menuitemradio", "option", "tab"]);
const CHOICE_BUTTON =
  /^(?:add flair and tags(?: ?\*)?|view all flairs?|add|apply|clear|cancel|close)$/i;
const POST_BUTTON = /^(?:post|submit)$/i;
const POST_BODY = /^post body\b/i;

/** The browser checks a control before it presses the mouse button. */
function isRefusedClick(error: unknown): boolean {
  return error instanceof PromotionBrowserHttpError && error.refusedBeforeInput;
}

/** Enter in a form field can submit the form, so a radio accepts only Space. */
function isChoiceKey(control: FocusedControl, key: string): boolean {
  if (control.type === "submit") return false;
  if (control.type === "radio" || CHOICE_ROLES.has(control.role ?? ""))
    return key === " ";
  const button = control.tag === "button" || control.role === "button";
  return (
    button &&
    !POST_BUTTON.test(control.name) &&
    (control.inPicker || CHOICE_BUTTON.test(control.name))
  );
}

/**
 * The agent works Reddit's composer by pointer or keyboard, whichever responds.
 * Choosing options never counts as posting. The run may post once.
 */
export class RedditComposerControls {
  private posted = false;

  constructor(
    private readonly input: {
      browser: PromotionBrowser;
      journal: PromotionTaskJournal;
      targetId: string;
      reconciliation: boolean;
    },
  ) {}

  async action(body: Action): Promise<Handled> {
    if (
      this.input.reconciliation ||
      body.credential !== undefined ||
      !["click", "press", "fill", "type"].includes(body.kind) ||
      !(await this.isOpen())
    )
      return { handled: false };
    if (body.kind === "press") return await this.press(body);
    return body.kind === "click"
      ? await this.click(body)
      : { handled: true, result: await this.write(body) };
  }

  /** Reddit adds the post type to the composer address after it loads. */
  private async isOpen(): Promise<boolean> {
    const url = new URL(await this.input.browser.currentUrl());
    url.searchParams.delete("type");
    return isRedditStandaloneComposerUrl(this.input.targetId, url);
  }

  private async click(body: Action): Promise<Handled> {
    const { ref } = body;
    if (ref === undefined) return { handled: false };
    const { browser } = this.input;
    const control = await browser.accessibleControl(ref);
    const name = (control.name ?? "").trim();
    const post = control.role === "button" && POST_BUTTON.test(name);
    const choice =
      CHOICE_ROLES.has(control.role) ||
      (control.role === "button" && CHOICE_BUTTON.test(name));
    if (!post && !choice) return { handled: false };
    if (post) {
      const { enabled } = await browser.controlState(ref);
      if (!enabled) throw new PromotionControlError(ref);
    }
    // A sent post leaves the composer; choosing an option must not.
    const click = () =>
      this.sendClick({
        kind: "click",
        ref,
        ...(post ? { waitNav: true } : {}),
      });
    return { handled: true, result: await (post ? this.post(click) : click()) };
  }

  private async sendClick(
    body: Action & { ref: string },
  ): Promise<PromotionActionResult> {
    try {
      return await this.input.browser.action(body);
    } catch (error: unknown) {
      throw isRefusedClick(error)
        ? new PromotionControlError(body.ref, "click_refused", error)
        : error;
    }
  }

  private async press(body: Action): Promise<Handled> {
    const { browser } = this.input;
    const key = body.key === "Space" ? " " : (body.key ?? "");
    const press = () => browser.action({ kind: "press", key });
    const pressPost = () =>
      browser.action({ kind: "press", key, waitNav: true });
    if (body.ref !== undefined)
      await browser.action({ kind: "focus", ref: body.ref });
    if (MOVE_KEYS.has(key)) return { handled: true, result: await press() };
    const control = FocusedControlSchema.parse(await browser.focusedControl());
    if (key === "Enter" || key === " ") {
      if (isChoiceKey(control, key))
        return { handled: true, result: await press() };
      if (control.tag === "button" && POST_BUTTON.test(control.name))
        return { handled: true, result: await this.post(pressPost) };
    }
    throw new Error(
      `Key not sent. In the composer, use Tab, arrows or Escape to move, Space or Enter on a flair control, and Enter on Post. Focus is on ${control.tag} "${control.name}".`,
    );
  }

  /** Filling an unsent composer cannot publish, so a failed fill is retryable. */
  private async write(body: Action): Promise<unknown> {
    if (this.posted) throw new Error("This run already submitted its post");
    const text = body.text ?? body.value;
    if (text === undefined) throw new Error("Composer text is missing");
    if (body.submit === true)
      throw new Error("Fill the composer first, then use its Post button");
    await this.input.journal.beforeMutation({
      key: body.ref ?? body.selector ?? "input",
      text,
    });
    const { browser } = this.input;
    if (body.ref !== undefined) {
      const { name } = await browser.accessibleControl(body.ref);
      if (POST_BODY.test((name ?? "").trim()))
        return await writeRedditPostBody(browser.redditReader(), text);
    }
    return await browser.action(body);
  }

  private async post(
    send: () => Promise<PromotionActionResult>,
  ): Promise<unknown> {
    if (this.posted)
      throw new Error(
        "This run already submitted its post. Inspect the result instead of submitting again.",
      );
    const { journal } = this.input;
    await journal.beforeMutation();
    try {
      const result = await send();
      this.posted = true;
      if (outcomeMayBeElsewhere(result)) journal.mutationFailed();
      return result;
    } catch (error: unknown) {
      if (error instanceof PromotionControlError) throw error;
      this.posted = true;
      journal.mutationFailed();
      throw error;
    }
  }
}
