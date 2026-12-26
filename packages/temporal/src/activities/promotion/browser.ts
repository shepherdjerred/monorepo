import { z } from "zod/v4";
import {
  assertRedditReplyPlacement,
  isRedditFlairDisclosure,
  followCreatedRedditPost,
  listingDescriptionScript,
} from "./access/browser-controls.ts";
import { promotionPublicUrl } from "./redaction.ts";
import { PromotionBrowserHttpError } from "./access/browser-http-error.ts";
import {
  browserHttpError,
  pageRateLimit,
  readPageAddress,
  type PromotionBrowserConnection,
  requestPromotionBrowser,
} from "./access/browser-connection.ts";
import {
  parsePromotionActionResult,
  type PromotionActionResult,
} from "./access/action-result.ts";
import {
  readPromotionBrowserSnapshot,
  type SnapshotScope,
  type AccessibleNode,
} from "./access/browser-snapshot.ts";
import {
  assertPromotionUrl,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import {
  captchaApplicationScript,
  captchaResponsePresent,
  captchaChallengePresent,
  focusedControlScript,
  redditPublicFeedScript,
} from "./browser-scripts.ts";
import {
  installChallengeCapture,
  readChallenge,
  applyCloudflareChallenge,
} from "./access/challenge-scripts.ts";
import type { PromotionChallenge } from "./solver.ts";
import {
  redditBrowserRateLimit,
  reportRedditBrowserFailure,
  RedditBrowserAccount,
} from "./access/reddit-account.ts";
import {
  readRedditListing,
  readRedditThread,
  readRedditThreadSnapshot,
  readRedditCommentReceipt,
  readRedditFeedPage,
  readRedditRules,
} from "./reddit-discovery/browser-reader.ts";
import {
  PromotionBrowserProfile,
  type PromotionBrowserOptions,
} from "./access/browser-profile.ts";
import {
  readPairedPromotionReceipt,
  readPromotionScreenshot,
} from "./access/paired-receipt.ts";

const EvaluationSchema = z.object({ result: z.unknown() });
const IdentifierSchema = z.object({ id: z.string().min(1) });
const PageStatusSchema = z.object({ httpStatus: z.number().int().optional() });
const ClosedTabSchema = z.object({ closed: z.boolean(), kept: z.boolean() });

const REQUEST_TIMEOUT_MS = 30_000;
/** Longer than the service's own limits, so it reports what happened. */
const PAGE_TIMEOUT_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 10_000;

/** Authenticated transport to the browser service for one owned tab. */
export class PromotionBrowser {
  private readonly target: PromotionTarget;
  private readonly connection: PromotionBrowserConnection;
  private readonly signal: AbortSignal;
  private readonly captureChallenges: boolean;
  private readonly options: PromotionBrowserOptions;
  private readonly reddit: RedditBrowserAccount;
  private tabId: string | undefined;
  private readonly profile: PromotionBrowserProfile;
  /** Tabs that this browser's own actions opened. They are never read. */
  private readonly openedTabs = new Set<string>();
  /** The site's status for the page this browser loaded, until it acts. */
  private pageStatus: number | undefined;
  private challengeState: PromotionChallenge | undefined;
  private lastSnapshot:
    | { url: string; scope: SnapshotScope | undefined }
    | undefined;
  private readonly controls = new Map<string, AccessibleNode>();

  constructor(
    target: PromotionTarget,
    connection: PromotionBrowserConnection,
    options: PromotionBrowserOptions,
  ) {
    this.target = target;
    this.connection = {
      baseUrl: connection.baseUrl.replace(/\/$/, ""),
      token: connection.token,
    };
    this.signal = options.signal;
    this.reddit = new RedditBrowserAccount(options);
    this.options = this.reddit.options;
    this.captureChallenges = options.captureChallenges !== false;
    this.profile = new PromotionBrowserProfile({
      account: target.account,
      profile: options.profile,
      temporaryProfile: options.temporaryProfile,
    });
  }

  private async request(
    suffix: string,
    body?: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number | undefined } = {},
  ): Promise<Response> {
    this.reddit.assertRequest(suffix);
    const response = await requestPromotionBrowser(this.connection, suffix, {
      body,
      signal: AbortSignal.any([
        options.signal ?? this.signal,
        AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
      ]),
    });
    if (response.ok) return response;
    if (response.status === 429)
      await this.reportRateLimit(response.headers.get("retry-after"));
    throw await browserHttpError(suffix, response);
  }

  private async json(
    suffix: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.request(suffix, body, { timeoutMs });
    return await response.json();
  }

  /** Records a rate limit against the signed-in Reddit account and stops it. */
  private async reportRateLimit(retryAfter: string | null): Promise<void> {
    if (this.options.redditAccount === undefined) return;
    const failure = redditBrowserRateLimit(retryAfter);
    await reportRedditBrowserFailure(this.options, failure);
    throw failure;
  }

  /** Loads a page. The service reports the site's own HTTP status. */
  private async load(suffix: string, body: unknown): Promise<void> {
    const page = await this.json(suffix, body, PAGE_TIMEOUT_MS);
    // Keep the tab before judging its page, so that cleanup can close it.
    this.tabId ??= IdentifierSchema.parse(page).id;
    this.pageStatus = PageStatusSchema.parse(page).httpStatus;
    const limited = pageRateLimit(page);
    if (limited === null) return;
    await this.reportRateLimit(limited.retryAfter);
    throw new PromotionBrowserHttpError(
      suffix,
      429,
      "The site answered HTTP 429 (too many requests)",
    );
  }

  private tab(): string {
    if (this.tabId === undefined)
      throw new Error("Open a promotion page first");
    return `/v1/tabs/${encodeURIComponent(this.tabId)}`;
  }

  private async evaluate(expression: string): Promise<unknown> {
    return EvaluationSchema.parse(
      await this.json(`${this.tab()}/evaluate`, { expression }),
    ).result;
  }

  /** Starts the profile, or joins its running browser, and opens one tab. */
  private async openTab(url: string): Promise<void> {
    await this.profile.prepare((suffix, body) => this.json(suffix, body));
    const session = IdentifierSchema.parse(
      await this.json(
        `/v1/profiles/${encodeURIComponent(this.profile.name)}/start`,
        { headed: false, extensions: true, humanize: false },
        PAGE_TIMEOUT_MS,
      ),
    );
    await this.load("/v1/tabs/open", {
      sessionId: session.id,
      url,
      // Runs in every document of this tab before the page's own scripts.
      ...(this.captureChallenges
        ? { initScript: installChallengeCapture }
        : {}),
    });
  }

  async currentUrl(): Promise<string> {
    const url = await readPageAddress((script) => this.evaluate(script));
    assertPromotionUrl(this.target, url);
    return url;
  }

  async open(address: string): Promise<{ url: string }> {
    const url = assertPromotionUrl(this.target, address);
    if (this.target.account === "reddit")
      await this.options.beforeRedditNavigation?.();
    this.controls.clear();
    this.lastSnapshot = undefined;
    this.pageStatus = undefined;
    await (this.tabId === undefined
      ? this.openTab(url.href)
      : this.load(`${this.tab()}/navigate`, { url: url.href }));
    return { url: promotionPublicUrl(await this.currentUrl()) };
  }

  async snapshot(requestedScope?: SnapshotScope) {
    this.controls.clear();
    const url = await this.currentUrl();
    const { nodes, text, publishedAt, scope } =
      await readPromotionBrowserSnapshot({
        url,
        targetId: this.target.id,
        httpStatus: this.pageStatus,
        scope: requestedScope,
        options: this.options,
        readSnapshot: (parameters) =>
          this.json(`${this.tab()}/snapshot?${parameters.toString()}`),
        evaluate: (script) => this.evaluate(script),
      });
    for (const node of nodes) this.controls.set(node.ref, node);
    this.lastSnapshot = { url, scope: scope && { ...scope } };
    return { url: promotionPublicUrl(url), text, publishedAt };
  }

  /**
   * Performs one native action, at most once. Unless the error says that the
   * page saw no input, a failed action may still have taken effect.
   */
  async action(body: Record<string, unknown>): Promise<PromotionActionResult> {
    const before = await this.currentUrl();
    // An action can replace the page, and its report has no HTTP status.
    this.pageStatus = undefined;
    const result = parsePromotionActionResult(
      await this.json(
        `${this.tab()}/action`,
        // Checked actions refuse covered or hidden controls. Humanized input
        // samples a different point each time.
        { ...body, checked: true, humanize: false },
        PAGE_TIMEOUT_MS,
      ),
    );
    for (const id of result.openedTabIds) this.openedTabs.add(id);
    const after = await this.currentUrl();
    await followCreatedRedditPost(this.target, after, this.open.bind(this));
    if (after !== before || result.navigated) this.controls.clear();
    return result;
  }

  redditReader() {
    return {
      currentUrl: () => this.currentUrl(),
      snapshot: (scope: { selector: string; depth?: number }) =>
        this.snapshot(scope),
      evaluate: (expression: string) => this.evaluate(expression),
    };
  }
  async readRedditListing(input: { subreddit: string; limit: number }) {
    return await readRedditListing(this.redditReader(), input);
  }
  async readRedditFeedPage(input: {
    subreddit: string;
    limit: number;
    account: string;
    after?: string | null;
  }) {
    return await readRedditFeedPage(this.redditReader(), input);
  }
  async readRedditRules(input: { subreddit: string; account: string }) {
    return await readRedditRules(this.redditReader(), input);
  }
  async readRedditThread(input: { account: string }) {
    return await readRedditThread(this.redditReader(), input);
  }
  readonly readRedditThreadSnapshot = (input: { account: string }) =>
    readRedditThreadSnapshot(this.redditReader(), input);
  readonly readRedditCommentReceipt = () =>
    readRedditCommentReceipt(this.redditReader());
  readonly readRedditPublicFeed = () => this.evaluate(redditPublicFeedScript);
  async assertRedditReplyThread() {
    assertRedditReplyPlacement(this.target, new URL(await this.currentUrl()));
  }
  async controlState(ref: string) {
    await this.accessibleControl(ref);
    const query = new URLSearchParams({ selector: ref, checked: "true" });
    const visible = z
      .object({ visible: z.boolean(), onScreen: z.boolean().optional() })
      .parse(await this.json(`${this.tab()}/visible?${query.toString()}`));
    const enabled = z
      .object({ enabled: z.boolean() })
      .parse(await this.json(`${this.tab()}/enabled?${query.toString()}`));
    return {
      rendered: visible.visible,
      onScreen: visible.onScreen ?? null,
      enabled: enabled.enabled,
    };
  }
  async isRedditFlairDisclosure(ref: string) {
    return isRedditFlairDisclosure(
      this.target,
      new URL(await this.currentUrl()),
      [...this.controls.values()],
      ref,
    );
  }
  readonly focusedControl = () => this.evaluate(focusedControlScript);
  /** Native hover may scroll/expose menus; it validates pointer access without forcing a click. */
  async preparePointer(ref: string): Promise<void> {
    await this.accessibleControl(ref);
    await this.action({ kind: "hover", ref });
    await this.accessibleControl(ref);
  }
  async followLink(
    body: Record<string, unknown>,
    address: string,
  ): Promise<PromotionActionResult> {
    assertPromotionUrl(this.target, address);
    if (this.target.account === "reddit")
      await this.options.beforeRedditNavigation?.();
    return await this.action(body);
  }
  async attribute(selector: string, name: string): Promise<string | null> {
    await this.currentUrl();
    const query = new URLSearchParams({ selector, name, checked: "true" });
    const result = await this.json(`${this.tab()}/attr?${query.toString()}`);
    return z.object({ value: z.string().nullable() }).parse(result).value;
  }
  async listingDescription(field: { name: string | null; id: string | null }) {
    await this.currentUrl();
    return z
      .string()
      .parse(await this.evaluate(listingDescriptionScript(field)));
  }
  async accessibleControl(ref: string) {
    await this.currentUrl();
    const node = this.controls.get(ref);
    if (node === undefined)
      throw new Error(
        "Refresh the relevant snapshot: control reference is absent",
      );
    return node;
  }
  async challenge(): Promise<PromotionChallenge> {
    const websiteURL = await this.currentUrl();
    const widget = z
      .object({
        type: z.enum(["RecaptchaV2TaskProxyless", "TurnstileTaskProxyless"]),
        websiteKey: z.string().min(1),
        action: z.string().optional(),
        cData: z.string().optional(),
        chlPageData: z.string().optional(),
      })
      .parse(await this.evaluate(readChallenge));
    const challenge = { ...widget, websiteURL };
    this.challengeState = challenge;
    return challenge;
  }

  async challengeContext() {
    const challenge = await this.challenge();
    const documentId = z
      .string()
      .min(1)
      .parse(await this.evaluate("window.__stormCaptchaCapture.documentId"));
    return { challenge, documentId };
  }

  async hasCaptchaResponse() {
    await this.currentUrl();
    return z.boolean().parse(await this.evaluate(captchaResponsePresent));
  }

  async requiresCaptchaResponse() {
    await this.currentUrl();
    const present = await this.evaluate(captchaChallengePresent);
    return z.boolean().parse(present) && !(await this.hasCaptchaResponse());
  }

  async applyChallenge(token: string): Promise<void> {
    await this.currentUrl();
    if (this.challengeState?.websiteURL !== (await this.currentUrl()))
      throw new Error("CAPTCHA page changed before token application");
    await this.evaluate(
      this.challengeState.chlPageData === undefined
        ? captchaApplicationScript(token)
        : applyCloudflareChallenge(token),
    );
    this.challengeState = undefined;
  }

  async screenshot() {
    await this.currentUrl();
    return readPromotionScreenshot(this.tab(), (suffix) =>
      this.request(suffix),
    );
  }

  pairedReceipt() {
    const path = this.tab();
    return readPairedPromotionReceipt(
      path,
      decodeURIComponent(path.slice("/v1/tabs/".length)),
      (suffix) => this.json(suffix),
    );
  }

  /** Independently reread the last successful region on this same receipt page. */
  async receiptSnapshot() {
    return await this.snapshot(await this.receiptScope());
  }

  async receiptScope() {
    const url = await this.currentUrl();
    return this.lastSnapshot?.url === url ? this.lastSnapshot.scope : undefined;
  }

  private keepRedditTab() {
    return (
      this.target.account === "reddit" &&
      (!this.captureChallenges || this.options.redditAccount !== undefined)
    );
  }

  private async closeTab(id: string, signal: AbortSignal) {
    const response = await this.request(
      `/v1/tabs/${encodeURIComponent(id)}/close`,
      { keepLastHeadedPage: true },
      { signal },
    );
    return ClosedTabSchema.parse(await response.json());
  }

  async close(): Promise<void> {
    if (await this.profile.close(this.connection)) {
      this.tabId = undefined;
      return;
    }
    if (this.tabId === undefined) return;
    const cleanupSignal = AbortSignal.timeout(CLEANUP_TIMEOUT_MS);
    for (const id of this.openedTabs) {
      try {
        await this.closeTab(id, cleanupSignal);
      } catch (error) {
        // The page may have closed its own popup already.
        if (!(
          error instanceof PromotionBrowserHttpError && error.status === 404
        ))
          throw error;
      }
    }
    this.openedTabs.clear();
    const { kept } = await this.closeTab(this.tabId, cleanupSignal);
    if (!kept || this.keepRedditTab()) return;
    // Closing the last headed window leaves Chrome unable to create a
    // later tab. Keep one clean landing page, not a verification form.
    await this.request(
      `${this.tab()}/navigate`,
      { url: this.target.url },
      { signal: cleanupSignal },
    );
  }
}
