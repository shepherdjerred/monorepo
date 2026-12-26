import { randomBytes } from "node:crypto";
import type { CDPSession, Page } from "patchright-core";
import {
  type AccessibilityRefs,
  BrowserOperationError,
  type ElementAddress,
  type ManagedTab,
} from "#core/types.ts";
import {
  callOnElement,
  findElement,
  type FrameSummary,
  readFrames,
  readMainDocument,
  staleElementError,
} from "./cdp.ts";
import {
  FIND_FIRST_MATCH,
  FIND_TOPMOST_MODAL,
  IS_INSIDE,
} from "./page-functions.ts";
import type { ElementFacts, FrameTree } from "./tree.ts";

const REF_RE = /^@?e\d+$/iu;
const FRAME_GONE_RE = /Frame with the given frameId is not found/u;
const UNSUPPORTED_SELECTOR_RE =
  /^(?:text|find|semantic|role|label|placeholder|alt|title|testid|first|last|nth):/iu;

/** Refs belong to one document; a new document starts a new numbering. */
export function refsFor(tab: ManagedTab, loaderId: string): AccessibilityRefs {
  if (tab.accessibility?.loaderId === loaderId) return tab.accessibility;
  const created: AccessibilityRefs = {
    loaderId,
    epoch: `ep_${randomBytes(12).toString("hex")}`,
    assigned: new Map(),
    nextRef: 0,
    current: new Map(),
  };
  tab.accessibility = created;
  return created;
}

type DomNode = {
  readonly backendNodeId: number;
  readonly nodeType: number;
  readonly localName: string;
  readonly attributes?: readonly string[];
  readonly children?: readonly DomNode[];
  readonly shadowRoots?: readonly DomNode[];
  readonly contentDocument?: DomNode;
  readonly pseudoElements?: readonly DomNode[];
};

function isSensitive(node: DomNode): boolean {
  if (node.localName !== "input" && node.localName !== "textarea") return false;
  const attributes = node.attributes ?? [];
  const read = (name: string) => {
    for (let index = 0; index < attributes.length; index += 2) {
      if (attributes[index]?.toLowerCase() === name) {
        return attributes[index + 1]?.trim().toLowerCase() ?? "";
      }
    }
    return "";
  };
  return (
    read("type") === "password" ||
    read("autocomplete")
      .split(/\s+/u)
      .some((token) =>
        ["current-password", "new-password", "one-time-code"].includes(token),
      )
  );
}

async function readElementFacts(
  cdp: CDPSession,
): Promise<Map<number, ElementFacts>> {
  const { root } = await cdp.send("DOM.getDocument", {
    depth: -1,
    pierce: true,
  });
  const facts = new Map<number, ElementFacts>();
  const pending: DomNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    facts.set(node.backendNodeId, {
      // Pseudo-elements such as ::marker are drawn text, not elements.
      tag:
        node.nodeType === 1 && !node.localName.startsWith("::")
          ? node.localName
          : "",
      sensitive: isSensitive(node),
    });
    pending.push(
      ...(node.children ?? []),
      ...(node.shadowRoots ?? []),
      ...(node.pseudoElements ?? []),
      ...(node.contentDocument === undefined ? [] : [node.contentDocument]),
    );
  }
  return facts;
}

export type PageTrees = {
  readonly main: FrameSummary;
  readonly frames: readonly FrameTree[];
  readonly facts: ReadonlyMap<number, ElementFacts>;
  /** Frames of the page that Chrome runs elsewhere, so `frames` lacks them. */
  readonly omittedFrames: number;
};

/** Chrome's tree of one frame; null when an embedded frame has closed. */
async function readFrameTree(
  cdp: CDPSession,
  frame: FrameSummary,
): Promise<FrameTree | null> {
  try {
    const { nodes } = await cdp.send("Accessibility.getFullAXTree", {
      frameId: frame.frameId,
    });
    return { frame, nodes };
  } catch (error) {
    const closed =
      frame.owner !== null &&
      error instanceof Error &&
      FRAME_GONE_RE.test(error.message);
    if (closed) return null;
    throw error;
  }
}

/** Reads every frame; null when an embedded frame closed during the read. */
export async function readPageTrees(
  cdp: CDPSession,
  page: Page,
): Promise<PageTrees | null> {
  const framesBefore = page.frames().length;
  const summaries = await readFrames(cdp);
  const [main] = summaries;
  if (main === undefined) throw staleElementError("document");
  const frames: FrameTree[] = [];
  for (const frame of summaries) {
    const tree = await readFrameTree(cdp, frame);
    if (tree === null) return null;
    frames.push(tree);
  }
  const facts = await readElementFacts(cdp);
  // A frame that closes during the read must not hide one that was left out.
  const inPage = Math.max(framesBefore, page.frames().length);
  return {
    main,
    frames,
    facts,
    omittedFrames: Math.max(0, inPage - frames.length),
  };
}

export async function findTopmostModal(
  cdp: CDPSession,
  frameId: string,
): Promise<ElementAddress | null> {
  return findElement(cdp, {
    frameId,
    scope: null,
    functionDeclaration: FIND_TOPMOST_MODAL,
  });
}

function parseSelector(raw: string): { kind: "css" | "xpath"; value: string } {
  const value = raw.trim();
  if (UNSUPPORTED_SELECTOR_RE.test(value)) {
    throw new BrowserOperationError({
      code: "unsupported_selector",
      status: 400,
      message:
        "This mode takes a ref, a CSS selector, or an XPath expression (xpath:...)",
      dispatched: false,
    });
  }
  if (/^xpath:/iu.test(value)) return { kind: "xpath", value: value.slice(6) };
  if (value.startsWith("//") || value.startsWith("(//")) {
    return { kind: "xpath", value };
  }
  return { kind: "css", value: value.replace(/^css:/iu, "") };
}

function lookUpRef(
  tab: ManagedTab,
  loaderId: string,
  raw: string,
): ElementAddress {
  const ref = raw.replace(/^@/u, "").trim().toLowerCase();
  const refs = tab.accessibility;
  const address =
    refs?.loaderId === loaderId ? refs.current.get(ref) : undefined;
  if (address === undefined) throw staleElementError(`ref ${ref}`);
  return address;
}

async function assertInsideModal(
  cdp: CDPSession,
  options: {
    readonly element: ElementAddress;
    readonly modal: ElementAddress;
    readonly subject: string;
  },
): Promise<void> {
  // The dialog is in the main frame, so a framed element counts as its iframe.
  let current: ElementAddress | null = options.element;
  if (current.frameId !== options.modal.frameId) {
    const frames = await readFrames(cdp);
    while (current !== null && current.frameId !== options.modal.frameId) {
      const frameId: string = current.frameId;
      current = frames.find((item) => item.frameId === frameId)?.owner ?? null;
    }
  }
  const inside =
    current !== null &&
    (await callOnElement(cdp, current, IS_INSIDE, {
      elementArg: options.modal,
    })) === true;
  if (!inside) {
    throw new BrowserOperationError({
      code: "outside_dialog",
      status: 400,
      message: `${options.subject} is outside the topmost dialog`,
      dispatched: false,
    });
  }
}

/**
 * Resolves a ref or selector to one element. While a modal dialog is open a
 * selector is searched only inside it, and `purpose: "act"` refuses a ref
 * behind it.
 */
export async function resolveElement(
  cdp: CDPSession,
  tab: ManagedTab,
  options: {
    readonly target: string;
    readonly purpose: "act" | "read";
  },
): Promise<ElementAddress> {
  const main = await readMainDocument(cdp);
  const modal = await findTopmostModal(cdp, main.frameId);
  if (REF_RE.test(options.target.trim())) {
    const element = lookUpRef(tab, main.loaderId, options.target);
    if (modal !== null && options.purpose === "act") {
      await assertInsideModal(cdp, {
        element,
        modal,
        subject: `ref ${options.target}`,
      });
    }
    return element;
  }
  const { kind, value } = parseSelector(options.target);
  let found: ElementAddress | null;
  try {
    found = await findElement(cdp, {
      frameId: main.frameId,
      scope: modal,
      functionDeclaration: FIND_FIRST_MATCH,
      args: [kind, value],
    });
  } catch (error) {
    if (!(error instanceof Error) || !/SyntaxError/u.test(error.message)) {
      throw error;
    }
    throw new BrowserOperationError({
      code: "invalid_selector",
      status: 400,
      message: "The selector is not valid CSS or XPath",
      dispatched: false,
    });
  }
  if (found === null) {
    throw new BrowserOperationError({
      code: "element_not_found",
      status: 404,
      message: `element not found${modal === null ? "" : " in the topmost dialog"}`,
      dispatched: false,
    });
  }
  return found;
}

export function sameElement(
  a: ElementAddress | null,
  b: ElementAddress | null,
): boolean {
  return a?.backendNodeId === b?.backendNodeId && a?.frameId === b?.frameId;
}
