import type { PromotionTarget } from "#shared/promotion/model.ts";
import {
  isRedditStandaloneComposerUrl,
  redditCreatedPostUrl,
  redditStandaloneComposer,
} from "#activities/promotion/reddit-discovery/browser-scripts.ts";
import type { AccessibleNode } from "./browser-snapshot.ts";
import type { PromotionTaskJournal } from "#activities/promotion/publication/task.ts";

type BrowserControls = {
  attribute: (ref: string, name: string) => Promise<string | null>;
  currentUrl: () => Promise<string>;
  followLink: (
    body: Record<string, unknown>,
    address: string,
  ) => Promise<unknown>;
  accessibleControl: (ref: string) => Promise<AccessibleNode>;
};

export async function followCreatedRedditPost(
  target: PromotionTarget,
  address: string,
  open: (url: string) => Promise<unknown>,
) {
  if (target.action !== "repost") return;
  const created = redditCreatedPostUrl(target.id, address);
  if (created !== undefined) await open(created);
}

export function assertRedditReplyPlacement(
  target: PromotionTarget,
  current: URL,
) {
  const assigned = new URL(target.url);
  if (
    target.action !== "reply" ||
    current.hostname !== "old.reddit.com" ||
    !current.pathname.startsWith(assigned.pathname) ||
    current.pathname.slice(assigned.pathname.length).split("/").filter(Boolean)
      .length > 1
  )
    throw new Error("Reddit reply requires the assigned top-level thread");
}

export function assertPromotionScreenshot(bytes: Uint8Array) {
  if (
    ![137, 80, 78, 71, 13, 10, 26, 10].every(
      (byte, index) => bytes[index] === byte,
    )
  )
    throw new Error("Promotion screenshot response is not a PNG image");
  if (bytes.length > 10 * 1024 * 1024)
    throw new Error("Promotion screenshot exceeds size limit");
}

export function isRedditFlairDisclosure(
  target: PromotionTarget,
  url: URL,
  nodes: AccessibleNode[],
  ref: string,
) {
  if (
    target.action !== "repost" ||
    target.account !== "reddit" ||
    url.hostname !== "old.reddit.com" ||
    !/\/submit\/?$/.test(url.pathname)
  )
    return false;
  const index = nodes.findIndex((node) => node.ref === ref);
  const node = nodes[index];
  const label = nodes[index - 2];
  return (
    node?.role === "button" &&
    node.tag === "button" &&
    node.name?.toLowerCase() === "select" &&
    label?.role === "StaticText" &&
    label.name === "Choose A Flair" &&
    node.depth !== undefined &&
    label.depth === node.depth - 1
  );
}

const MCSERVERS_FLAIR_LABEL = "Add flair and tags *";

function isMcserversFlairButton(node: AccessibleNode) {
  return (
    node.tag === "button" &&
    node.role === "button" &&
    (node.name === MCSERVERS_FLAIR_LABEL ||
      node.name === "Add flair and tags") &&
    node.disabled !== true
  );
}

/** Read the actual focused control, including focus retargeted to a shadow host. */
export function redditFlairFocusScript(composer: string) {
  const expected = new URL(composer);
  const expectedPath = expected.pathname.toLowerCase().replace(/\/$/, "");
  return String.raw`(() => {
  let focused = document.activeElement;
  let inFlairModal = false;
  while (focused?.shadowRoot?.activeElement) {
    inFlairModal ||= focused.localName === "r-post-flairs-modal";
    focused = focused.shadowRoot.activeElement;
  }
  const currentPath = location.pathname.toLowerCase().replace(/\/$/, "");
  if (
    location.origin !== ${JSON.stringify(expected.origin)} ||
    currentPath !== ${JSON.stringify(expectedPath)} ||
    location.search !== "" ||
    location.hash !== "" ||
    focused?.localName !== "button" ||
    focused.getAttribute("type") !== "button" ||
    focused.disabled ||
    !(inFlairModal || focused.closest("r-post-flairs-modal")) ||
    !["Add flair and tags", "Add flair and tags *"].includes(focused.innerText.replace(/\s+/g, " ").trim())
  ) return false;
  let hasBlankTitle = false;
  const roots = [document];
  while (roots.length) {
    for (const element of roots.pop().querySelectorAll("*")) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
      if (!element.matches('textarea,[contenteditable="true"],[role="textbox"]') ||
          !element.getClientRects().length) continue;
      if ((element.value ?? element.innerText ?? "").trim() !== "") return false;
      if (/title/i.test(element.getAttribute("aria-label") ?? element.getAttribute("placeholder") ?? element.name ?? "")) {
        hasBlankTitle = true;
      }
    }
  }
  return hasBlankTitle;
})()`;
}

export function createMcserversFlairOpener(input: {
  browser: Pick<
    BrowserControls,
    "accessibleControl" | "attribute" | "currentUrl"
  > & {
    controlState: (
      ref: string,
    ) => Promise<{ rendered: boolean; enabled: boolean }>;
    hasFocusedMcserversFlair: () => Promise<boolean>;
    action: (
      operation:
        | { kind: "focus"; ref: string }
        | { kind: "press"; key: "Enter" },
    ) => Promise<unknown>;
  };
  targetId: string;
  reconciliation: boolean;
}) {
  const { browser, targetId, reconciliation } = input;
  const composer = redditStandaloneComposer(targetId);
  let activated = false;
  return async (body: {
    kind: string;
    ref?: string | undefined;
    submit?: boolean | undefined;
    waitNav?: boolean | undefined;
    credential?: string | undefined;
  }) => {
    const { ref } = body;
    if (
      ref === undefined ||
      reconciliation ||
      composer === undefined ||
      body.kind !== "click" ||
      body.submit === true ||
      body.waitNav === true ||
      body.credential !== undefined ||
      !isRedditStandaloneComposerUrl(targetId, await browser.currentUrl()) ||
      !isMcserversFlairButton(await browser.accessibleControl(ref))
    )
      return false;
    if (activated)
      throw new Error("The Reddit flair picker was already opened");
    const { rendered, enabled } = await browser.controlState(ref);
    if (
      !rendered ||
      !enabled ||
      (await browser.attribute(ref, "type")) !== "button"
    )
      throw new Error("The Reddit flair picker is unavailable");
    await browser.action({ kind: "focus", ref });
    if (!(await browser.hasFocusedMcserversFlair()))
      throw new Error(
        "The Reddit flair button did not receive focus in a blank composer",
      );
    activated = true;
    await browser.action({ kind: "press", key: "Enter" });
    if (!isRedditStandaloneComposerUrl(targetId, await browser.currentUrl()))
      throw new Error("The Reddit flair picker changed the composer route");
    return true;
  };
}

export async function hasFocusedRedditFlair(
  targetId: string,
  evaluate: (script: string) => Promise<unknown>,
) {
  const composer = redditStandaloneComposer(targetId);
  return (
    composer !== undefined &&
    (await evaluate(redditFlairFocusScript(composer))) === true
  );
}

export async function isPromotionSearchAction(
  browser: Pick<BrowserControls, "attribute">,
  body: { kind: string; ref?: string | undefined; key?: string | undefined },
) {
  if (
    body.ref === undefined ||
    (body.kind === "press" && body.key !== "Enter") ||
    !["fill", "type", "press"].includes(body.kind)
  )
    return false;
  const type = await browser.attribute(body.ref, "type");
  if (type === "search") return true;
  const role = await browser.attribute(body.ref, "role");
  return (
    role === "searchbox" ||
    (role === "combobox" &&
      /\bsearch\b/i.test(
        (await browser.attribute(body.ref, "aria-label")) ?? "",
      ))
  );
}

export function listingDescriptionScript(field: {
  name: string | null;
  id: string | null;
}) {
  return `(() => {
    const {name,id} = ${JSON.stringify(field)};
    const matches = Array.from(document.querySelectorAll("textarea")).filter(
      (item) => (name === null || item.name === name) && (id === null || item.id === id)
    );
    return matches.length === 1 ? matches[0].value : null;
  })()`;
}

export function isPromotionEffectUrl(address: URL): boolean {
  return /\b(?:bump|vote|delete|remove|logout|send|confirm)\b/i.test(
    decodeURIComponent(`${address.pathname} ${address.search}`),
  );
}

export function isPromotionEffectLink(
  address: URL,
  href: string,
  label: string,
): boolean {
  return (
    isPromotionEffectUrl(address) ||
    /\b(?:bump|vote|delete|remove|save|logout|log out|sign out|purchase|join|accept)\b/i.test(
      label,
    ) ||
    ((href === "" || href.startsWith("#")) &&
      /\b(?:publish|post|reply|send|submit|comment)\b/i.test(label))
  );
}

export async function followPromotionLink(input: {
  browser: BrowserControls;
  journal: PromotionTaskJournal;
  body: Record<string, unknown> & { ref: string };
  label: string;
  approvedNews: boolean;
  navigated: () => void;
}): Promise<unknown> {
  const { browser, journal, body } = input;
  const href = await browser.attribute(body.ref, "href");
  if (href === null) throw new Error("Navigation link has no URL");
  const before = await browser.currentUrl();
  const address = new URL(href, before);
  const mutation = isPromotionEffectLink(address, href, input.label);
  if (mutation && input.approvedNews)
    throw new Error("News navigation cannot submit or modify content");
  if (mutation) await journal.beforeMutation();
  try {
    const result = await browser.followLink(body, address.href);
    if ((await browser.currentUrl()) !== before) input.navigated();
    return result;
  } catch (error: unknown) {
    if (mutation) journal.mutationFailed();
    throw error;
  }
}

export async function isPromotionDisclosure(
  browser: BrowserControls,
  ref: string,
) {
  const node = await browser.accessibleControl(ref);
  if (
    !["button", "tab"].includes(node.role) ||
    /\b(?:bump|vote|publish|post|reply|comment|send|submit|purchase|delete|remove|save|accept|join)\b/i.test(
      node.name ?? "",
    )
  )
    return false;
  const type = await browser.attribute(ref, "type");
  if (type === "submit" || type === "reset") return false;
  if (node.role === "tab") return true;
  const popup = await browser.attribute(ref, "aria-haspopup");
  return (
    ["true", "menu", "listbox", "tree", "grid", "dialog"].includes(
      popup ?? "",
    ) ||
    ["true", "false"].includes(
      (await browser.attribute(ref, "aria-expanded")) ?? "",
    )
  );
}
