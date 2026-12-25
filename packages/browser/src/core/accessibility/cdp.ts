import type { CDPSession, Page } from "patchright-core";
import { BrowserOperationError, type ElementAddress } from "#core/types.ts";

const sessions = new WeakMap<Page, Promise<CDPSession>>();

async function attach(page: Page): Promise<CDPSession> {
  try {
    return await page.context().newCDPSession(page);
  } catch (error) {
    // A failed attach must not be cached as this page's session.
    sessions.delete(page);
    throw error;
  }
}

/** One DevTools session per page; it survives navigations of that page. */
export function pageCdp(page: Page): Promise<CDPSession> {
  const existing = sessions.get(page);
  if (existing !== undefined) return existing;
  const created = attach(page);
  sessions.set(page, created);
  return created;
}

export type FrameSummary = {
  readonly frameId: string;
  readonly loaderId: string;
  readonly url: string;
  /** The iframe element that holds this frame; null for the main frame. */
  readonly owner: ElementAddress | null;
};

type FrameTreeNode = {
  readonly frame: {
    readonly id: string;
    readonly loaderId: string;
    readonly url: string;
  };
  readonly childFrames?: readonly FrameTreeNode[];
};

export type MainDocument = {
  readonly frameId: string;
  readonly loaderId: string;
  readonly url: string;
};

export async function readMainDocument(cdp: CDPSession): Promise<MainDocument> {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { id, loaderId, url, urlFragment } = frameTree.frame;
  return { frameId: id, loaderId, url: `${url}${urlFragment ?? ""}` };
}

/** Every frame that shares the page's process, main frame first. */
export async function readFrames(cdp: CDPSession): Promise<FrameSummary[]> {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const frames: FrameSummary[] = [];
  const visit = async (node: FrameTreeNode, parent: string | null) => {
    let owner: ElementAddress | null = null;
    if (parent !== null) {
      const { backendNodeId } = await cdp.send("DOM.getFrameOwner", {
        frameId: node.frame.id,
      });
      owner = { backendNodeId, frameId: parent };
    }
    frames.push({
      frameId: node.frame.id,
      loaderId: node.frame.loaderId,
      url: node.frame.url,
      owner,
    });
    for (const child of node.childFrames ?? []) {
      await visit(child, node.frame.id);
    }
  };
  await visit(frameTree, null);
  return frames;
}

async function isolatedWorld(
  cdp: CDPSession,
  frameId: string,
): Promise<number> {
  // Page scripts cannot patch the DOM functions these checks rely on.
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId,
    worldName: "browser-service",
  });
  return executionContextId;
}

export function staleElementError(subject: string): BrowserOperationError {
  return new BrowserOperationError({
    code: "ref_not_found",
    status: 404,
    message: `${subject} not found - take an accessibility snapshot first`,
    dispatched: false,
  });
}

async function resolveObject(
  cdp: CDPSession,
  element: ElementAddress,
): Promise<string> {
  const executionContextId = await isolatedWorld(cdp, element.frameId);
  const { object } = await cdp.send("DOM.resolveNode", {
    backendNodeId: element.backendNodeId,
    executionContextId,
  });
  if (object.objectId === undefined) throw staleElementError("element");
  return object.objectId;
}

function scriptFailure(description: string | undefined): Error {
  return new Error(`Browser check failed: ${description ?? "unknown error"}`);
}

/** Runs a function with `this` bound to the element and returns its JSON value. */
export async function callOnElement(
  cdp: CDPSession,
  element: ElementAddress,
  functionDeclaration: string,
  options: {
    readonly args?: readonly unknown[];
    /** Another element of the same frame, passed before `args`. */
    readonly elementArg?: ElementAddress;
    readonly userGesture?: boolean;
  } = {},
): Promise<unknown> {
  let objectId: string;
  const elementArgs: { objectId: string }[] = [];
  try {
    objectId = await resolveObject(cdp, element);
    if (options.elementArg !== undefined) {
      elementArgs.push({
        objectId: await resolveObject(cdp, options.elementArg),
      });
    }
  } catch (error) {
    if (error instanceof BrowserOperationError) throw error;
    throw staleElementError("element");
  }
  const outcome = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration,
    objectId,
    arguments: [
      ...elementArgs,
      ...(options.args ?? []).map((value) => ({ value })),
    ],
    returnByValue: true,
    userGesture: options.userGesture ?? false,
  });
  if (outcome.exceptionDetails !== undefined) {
    throw scriptFailure(outcome.exceptionDetails.exception?.description);
  }
  const value: unknown = outcome.result.value;
  return value;
}

/**
 * Runs an element lookup in a frame, or below one element when `scope` is set.
 * Returns null when the function finds nothing.
 */
export async function findElement(
  cdp: CDPSession,
  options: {
    readonly frameId: string;
    readonly scope: ElementAddress | null;
    readonly functionDeclaration: string;
    readonly args?: readonly unknown[];
  },
): Promise<ElementAddress | null> {
  const args = (options.args ?? []).map((value) => ({ value }));
  const executionContextId = await isolatedWorld(cdp, options.frameId);
  const root =
    options.scope === null
      ? await cdp.send("Runtime.evaluate", {
          expression: "document",
          contextId: executionContextId,
        })
      : { result: { objectId: await resolveObject(cdp, options.scope) } };
  const objectId = root.result.objectId;
  if (objectId === undefined) throw staleElementError("document");
  const outcome = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: options.functionDeclaration,
    objectId,
    arguments: args,
  });
  if (outcome.exceptionDetails !== undefined) {
    throw scriptFailure(outcome.exceptionDetails.exception?.description);
  }
  const found = outcome.result.objectId;
  if (found === undefined) return null;
  const { node } = await cdp.send("DOM.describeNode", { objectId: found });
  return { backendNodeId: node.backendNodeId, frameId: options.frameId };
}
