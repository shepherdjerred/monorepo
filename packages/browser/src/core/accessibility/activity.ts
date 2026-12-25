import type { CDPSession, Dialog, Page, Request } from "patchright-core";
import { bestEffort } from "#core/types.ts";
import { type MainDocument, readMainDocument } from "./cdp.ts";

const POLL_MS = 25;

function withoutFragment(url: string): string {
  const [address = ""] = url.split("#");
  return address;
}

export function documentChanged(
  before: MainDocument,
  after: MainDocument,
): boolean {
  return (
    before.loaderId !== after.loaderId ||
    withoutFragment(before.url) !== withoutFragment(after.url)
  );
}

/** Records what the page does while one action runs. */
export class PageActivity {
  readonly popups: Page[] = [];
  readonly dialogs: string[] = [];
  private readonly pendingNavigations = new Set<Request>();
  private readonly stops: (() => void)[] = [];

  constructor(private readonly page: Page) {
    const onRequest = (request: Request) => {
      if (this.isMainNavigation(request)) this.pendingNavigations.add(request);
    };
    const onFailed = (request: Request) => {
      this.pendingNavigations.delete(request);
    };
    const onPopup = (popup: Page) => {
      this.popups.push(popup);
    };
    const onDialog = (dialog: Dialog) => {
      const kind = dialog.type();
      // Nobody can answer a page's question here, so it is always declined.
      // Leaving the page is not a question the caller asked to be held on.
      if (kind === "beforeunload") {
        void bestEffort(() => dialog.accept());
        return;
      }
      this.dialogs.push(kind);
      void bestEffort(() => dialog.dismiss());
    };
    page.on("request", onRequest);
    page.on("requestfailed", onFailed);
    page.on("popup", onPopup);
    page.on("dialog", onDialog);
    this.stops.push(() => {
      page.off("request", onRequest);
      page.off("requestfailed", onFailed);
      page.off("popup", onPopup);
      page.off("dialog", onDialog);
    });
  }

  private isMainNavigation(request: Request): boolean {
    return (
      request.isNavigationRequest() && request.frame() === this.page.mainFrame()
    );
  }

  /** The address of a navigation that started but has not produced a document. */
  pendingNavigation(): string | null {
    const [request] = this.pendingNavigations;
    return request?.url() ?? null;
  }

  stop(): void {
    for (const stop of this.stops) stop();
  }
}

/**
 * Waits until the page's document changes. Gives up after `quietMs` when no
 * navigation has started, and after `deadlineMs` when one has.
 */
export async function awaitDocumentChange(options: {
  readonly cdp: CDPSession;
  readonly activity: PageActivity;
  readonly before: MainDocument;
  readonly quietMs: number;
  readonly deadlineMs: number;
}): Promise<{ readonly after: MainDocument; readonly changed: boolean }> {
  const started = Date.now();
  for (;;) {
    const after = await readMainDocument(options.cdp);
    if (documentChanged(options.before, after)) return { after, changed: true };
    const elapsed = Date.now() - started;
    const limit =
      options.activity.pendingNavigation() === null
        ? options.quietMs
        : options.deadlineMs;
    if (elapsed >= limit) return { after, changed: false };
    await Bun.sleep(POLL_MS);
  }
}
