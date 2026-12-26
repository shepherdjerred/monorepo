import type { CDPSession } from "patchright-core";
import type {
  AccessibilityNode,
  AccessibilitySnapshotInput,
  AccessibilitySnapshotResult,
  PairedCaptureResult,
} from "#contract/accessibility-schemas.ts";
import { refLabels } from "#core/report-redaction.ts";
import {
  type AccessibilityRefs,
  BrowserIdpiBlockedError,
  BrowserOperationError,
  type ElementAddress,
  type ManagedTab,
} from "#core/types.ts";
import { guardAccessibilityText } from "#security/accessibility-guard.ts";
import { isTrustedLocalOrigin } from "#security/idpi.ts";
import { sanitizeUrl } from "#security/policy.ts";
import { pageCdp, readMainDocument } from "./cdp.ts";
import {
  findTopmostModal,
  type PageTrees,
  readPageTrees,
  refsFor,
  resolveElement,
  sameElement,
} from "./read-page.ts";
import { assignRefs, flattenTrees, type UnnumberedNode } from "./tree.ts";

export type ScanContext = {
  readonly tab: ManagedTab;
  readonly extraTrustedDomains: readonly string[];
  readonly onWarning: (url: string, detail: string) => void;
  readonly onBlocked: (url: string, detail: string) => void;
};

/** The parts of a result a caller must read before trusting its content. */
type ScanFields = Pick<
  AccessibilitySnapshotResult,
  "untrustedContent" | "idpiNotice" | "idpiWarning"
>;

function pageChanged(message: string): BrowserOperationError {
  return new BrowserOperationError({
    code: "page_changed",
    status: 409,
    message,
    retryable: true,
  });
}

async function scan(
  context: ScanContext,
  page: {
    readonly url: string;
    readonly title: string;
    readonly trees: PageTrees;
    readonly nodes: readonly UnnumberedNode[];
  },
): Promise<ScanFields> {
  // One untrusted frame makes the whole snapshot untrusted.
  const origin =
    page.trees.frames
      .map((item) => item.frame.url)
      .find(
        (url) =>
          /^https?:/iu.test(url) &&
          !isTrustedLocalOrigin(url, context.extraTrustedDomains),
      ) ?? page.url;
  const guarded = await guardAccessibilityText({
    nodeText: page.nodes
      .map((node) => node.scanText)
      .filter((line) => line !== "")
      .map((line) => `${line}\n`)
      .join(""),
    title: page.title,
    address: sanitizeUrl(page.url),
    origin,
    tabId: context.tab.id,
    extraTrustedDomains: context.extraTrustedDomains,
  });
  if (guarded.blockReason !== undefined) {
    context.onBlocked(page.url, guarded.blockReason);
    throw new BrowserIdpiBlockedError(guarded.blockReason);
  }
  if (guarded.idpiWarning !== undefined) {
    context.onWarning(page.url, guarded.idpiWarning);
  }
  return {
    untrustedContent: guarded.untrustedContent,
    idpiNotice: guarded.idpiNotice,
    ...(guarded.idpiWarning === undefined
      ? {}
      : { idpiWarning: guarded.idpiWarning }),
  };
}

function assertWholePage(tab: ManagedTab): void {
  if (tab.activeFrame === null || tab.activeFrame.isDetached()) return;
  throw new BrowserOperationError({
    code: "frame_selected",
    status: 400,
    message:
      'Accessibility mode reads the whole page; switch the tab\'s frame to "main" first',
    dispatched: false,
  });
}

/** Opens a page for accessibility work, or refuses while a frame is selected. */
export async function openAccessibility(tab: ManagedTab): Promise<CDPSession> {
  assertWholePage(tab);
  return pageCdp(tab.page);
}

function publish(
  refs: AccessibilityRefs,
  trees: PageTrees,
  nodes: readonly UnnumberedNode[],
): {
  readonly nodes: AccessibilityNode[];
  readonly epoch: AccessibilitySnapshotResult["epoch"];
} {
  return {
    nodes: assignRefs(refs, nodes),
    epoch: {
      frameId: trees.main.frameId,
      loaderId: trees.main.loaderId,
      domEpoch: refs.epoch,
    },
  };
}

type StableRead = {
  readonly trees: PageTrees;
  readonly scope: ElementAddress | null;
  readonly modal: ElementAddress | null;
};

/** Reads the page once; null when it navigated, lost a frame or changed dialog. */
async function readOnce(
  cdp: CDPSession,
  tab: ManagedTab,
  selector: string | undefined,
): Promise<StableRead | null> {
  const before = await readMainDocument(cdp);
  const modal = await findTopmostModal(cdp, before.frameId);
  const scope =
    selector === undefined
      ? modal
      : await resolveElement(cdp, tab, { target: selector, purpose: "act" });
  const trees = await readPageTrees(cdp, tab.page);
  if (trees === null) return null;
  const modalAfter = await findTopmostModal(cdp, trees.main.frameId);
  const after = await readMainDocument(cdp);
  const stable =
    before.loaderId === after.loaderId &&
    before.loaderId === trees.main.loaderId &&
    sameElement(modal, modalAfter);
  return stable ? { trees, scope, modal } : null;
}

export async function buildAccessibilitySnapshot(
  context: ScanContext,
  input: AccessibilitySnapshotInput,
): Promise<AccessibilitySnapshotResult> {
  const { tab } = context;
  const cdp = await openAccessibility(tab);
  const read =
    (await readOnce(cdp, tab, input.selector)) ??
    (await readOnce(cdp, tab, input.selector));
  if (read === null) {
    throw pageChanged("The page changed twice during the snapshot");
  }
  const refs = refsFor(tab, read.trees.main.loaderId);
  // From here only this snapshot's refs may resolve, also when it is refused.
  refs.current = new Map();
  const nodes = flattenTrees({
    frames: read.trees.frames,
    facts: read.trees.facts,
    scope: read.scope,
    maxDepth: input.depth,
  });
  const url = tab.page.url();
  const title = await tab.page.title();
  const scanned = await scan(context, { url, title, trees: read.trees, nodes });
  const published = publish(refs, read.trees, nodes);
  tab.refLabels = refLabels(published.nodes);
  return {
    tabId: tab.id,
    mode: "accessibility",
    url,
    title,
    ...published,
    dialogScoped: read.modal !== null,
    omittedFrames: read.trees.omittedFrames,
    ...scanned,
  };
}

/**
 * Takes a viewport screenshot and a whole-page accessibility snapshot of the
 * same document, and refuses both when the page navigated in between.
 */
export async function capturePage(
  context: ScanContext,
): Promise<PairedCaptureResult> {
  const { tab } = context;
  const cdp = await openAccessibility(tab);
  const started = new Date();
  const before = await readMainDocument(cdp);
  const image = await tab.page.screenshot({ type: "png", timeout: 20_000 });
  const trees = await readPageTrees(cdp, tab.page);
  if (trees === null) {
    throw pageChanged("An embedded frame closed during the capture");
  }
  const url = tab.page.url();
  const title = await tab.page.title();
  const after = await readMainDocument(cdp);
  if (
    before.frameId !== after.frameId ||
    before.loaderId !== after.loaderId ||
    before.loaderId !== trees.main.loaderId ||
    before.url !== after.url
  ) {
    throw new BrowserOperationError({
      code: "pairing_broken",
      status: 409,
      message:
        "pairing broken: navigation observed during capture window; the screenshot and snapshot may show different pages",
      retryable: true,
    });
  }
  const refs = refsFor(tab, trees.main.loaderId);
  refs.current = new Map();
  const nodes = flattenTrees({
    frames: trees.frames,
    facts: trees.facts,
    scope: null,
  });
  const scanned = await scan(context, { url, title, trees, nodes });
  const published = publish(refs, trees, nodes);
  tab.refLabels = refLabels(published.nodes);
  return {
    tabId: tab.id,
    status: "ok",
    url,
    title,
    capturedAt: started.toISOString(),
    epoch: published.epoch,
    pairing: {
      navigated: false,
      captureDurationMs: Date.now() - started.getTime(),
    },
    omittedFrames: trees.omittedFrames,
    ...scanned,
    image: {
      format: "png",
      coordinateSpace: "viewport",
      bytes: image.byteLength,
      base64: image.toString("base64"),
    },
    snapshot: {
      filter: "all",
      nodeCount: published.nodes.length,
      nodes: published.nodes,
    },
  };
}
