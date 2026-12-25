/**
 * Functions that run inside the page, in an isolated world. They are strings
 * because this package has no DOM typings and Chrome takes them as source.
 */

/** Finds the first match of a CSS or XPath selector, including open shadow roots. */
export const FIND_FIRST_MATCH = `function(kind, value) {
  const root = this;
  if (kind === "xpath") {
    const doc = root.nodeType === 9 ? root : root.ownerDocument;
    const hit = doc.evaluate(value, root, null, 9, null).singleNodeValue;
    return hit && (root.nodeType === 9 || root.contains(hit)) ? hit : null;
  }
  const visit = (scope) => {
    if (scope.nodeType === 1 && scope.matches(value)) return scope;
    const direct = scope.querySelector(value);
    if (direct) return direct;
    const shadows = [scope, ...scope.querySelectorAll("*")]
      .map((el) => el.shadowRoot).filter(Boolean);
    for (const shadow of shadows) {
      const hit = visit(shadow);
      if (hit) return hit;
    }
    return null;
  };
  return visit(root);
}`;

/**
 * Finds the modal dialog the user would interact with. Hit testing decides
 * which one is on top, because z-index values from different stacking contexts
 * cannot be compared. Ported from PinchTab 0.15.2 (MIT).
 */
export const FIND_TOPMOST_MODAL = `function() {
  const doc = this;
  const view = doc.defaultView;
  const parent = (node) => node && (node.parentNode || node.host || null);
  const contains = (outer, node) => {
    for (let cur = node; cur; cur = parent(cur)) if (cur === outer) return true;
    return false;
  };
  const candidates = new Set();
  const collect = (root) => {
    for (const el of root.querySelectorAll('dialog, [aria-modal="true"]')) candidates.add(el);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) collect(el.shadowRoot);
  };
  collect(doc);
  const shown = [...candidates].filter((el) => {
    if (!el.matches(":modal") && el.getAttribute("aria-modal") !== "true") return false;
    for (let cur = el; cur; cur = parent(cur)) {
      if (cur.nodeType !== 1) continue;
      if (cur.getAttribute("aria-hidden") === "true") return false;
      const style = view.getComputedStyle(cur);
      if (style.display === "none" || style.visibility !== "visible") return false;
      if (Number.parseFloat(style.opacity || "1") <= 0) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 &&
      r.left < view.innerWidth && r.top < view.innerHeight;
  });
  const leaves = shown.filter((el) => !shown.some((other) => other !== el && contains(el, other)));
  const points = leaves.flatMap((el) => {
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left), right = Math.min(view.innerWidth, r.right);
    const top = Math.max(0, r.top), bottom = Math.min(view.innerHeight, r.bottom);
    return [[.5, .5], [.2, .2], [.8, .2], [.2, .8], [.8, .8]].map(([x, y]) => [
      Math.min(view.innerWidth - 1, left + (right - left) * x),
      Math.min(view.innerHeight - 1, top + (bottom - top) * y),
    ]);
  });
  const deepHit = (x, y) => {
    let root = doc, hit = null;
    while (root) {
      const next = root.elementFromPoint(x, y);
      if (!next || next === hit) break;
      hit = next;
      root = next.shadowRoot;
    }
    return hit;
  };
  let best = null, bestHits = 0;
  for (const el of leaves) {
    const hits = points.filter(([x, y]) => contains(el, deepHit(x, y))).length;
    if (hits > 0 && hits >= bestHits) { best = el; bestHits = hits; }
  }
  return best;
}`;

/** Whether the element is inside `scope`, looking through shadow roots. */
export const IS_INSIDE = `function(scope) {
  for (let cur = this; cur; cur = cur.parentNode || cur.host || null) if (cur === scope) return true;
  return false;
}`;

/** Why the pointer cannot use this element, before looking at what covers it. */
export const DESCRIBE_POINTER_TARGET = `function() {
  if (this.nodeType !== 1) return { element: false };
  const style = this.ownerDocument.defaultView.getComputedStyle(this);
  const rect = this.getBoundingClientRect();
  return {
    element: true,
    connected: this.isConnected,
    width: rect.width,
    height: rect.height,
    shown: style.display !== "none" && style.visibility === "visible" && Number(style.opacity || "1") > 0,
    pointerEvents: style.pointerEvents,
  };
}`;

/**
 * What a real pointer at (x, y) would reach. The element, or something inside
 * it, must be on top at every shadow root between it and the document.
 */
export const HIT_TEST = `function(x, y) {
  const view = this.ownerDocument.defaultView;
  if (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight) return { onScreen: false };
  const tag = (el) => el ? el.localName : "none";
  for (let node = this; node;) {
    const root = node.getRootNode();
    const hit = root.elementFromPoint(x, y);
    if (!hit || !(hit === node || node.contains(hit))) return { onScreen: true, reached: false, top: tag(hit) };
    node = root.host || null;
  }
  return { onScreen: true, reached: true, top: tag(this) };
}`;

export const READ_VISIBLE = `function() {
  if (this.nodeType !== 1) return null;
  const rect = this.getBoundingClientRect();
  const style = this.ownerDocument.defaultView.getComputedStyle(this);
  return this.isConnected && this.checkVisibility() && style.visibility === "visible" &&
    style.opacity !== "0" && rect.width > 0 && rect.height > 0;
}`;

export const READ_ENABLED = `function() {
  return this.nodeType === 1 ? !this.matches(":disabled") : null;
}`;

export const READ_ATTRIBUTE = `function(name) {
  return this.nodeType === 1 ? { value: this.getAttribute(name) } : null;
}`;

/**
 * Sets the value the way a framework notices: through the element's own native
 * setter, followed by input and change events.
 */
export const FILL_VALUE = `function(text) {
  const doc = this.ownerDocument, view = doc.defaultView;
  const area = this instanceof view.HTMLTextAreaElement;
  const textInput = this instanceof view.HTMLInputElement &&
    !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(this.type);
  if (this.nodeType !== 1 || !(area || textInput || this.isContentEditable)) return "not_fillable";
  if (this.matches(":disabled") || this.readOnly === true) return "not_editable";
  this.focus();
  if (area || textInput) {
    const proto = area ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(this, text);
    this.dispatchEvent(new view.Event("input", { bubbles: true }));
    this.dispatchEvent(new view.Event("change", { bubbles: true }));
    const wanted = text.replace(/\\r\\n?/g, "\\n");
    return this.value === wanted ? "filled" : "changed_by_page";
  }
  view.getSelection().selectAllChildren(this);
  if (text === "") doc.execCommand("delete");
  else doc.execCommand("insertText", false, text);
  return "filled";
}`;

/** Picks an option by exact value, then exact text, then text ignoring case. */
export const SELECT_OPTION = `function(wanted) {
  if (this.localName !== "select") return "not_a_select";
  if (this.matches(":disabled")) return "not_editable";
  const options = [...this.options];
  const text = wanted.trim();
  const match = options.find((o) => o.value === wanted) ||
    options.find((o) => o.text.trim() === text) ||
    options.find((o) => o.text.trim().toLowerCase() === text.toLowerCase());
  if (!match) return "no_match";
  if (match.disabled) return "not_editable";
  this.focus();
  match.selected = true;
  const view = this.ownerDocument.defaultView;
  this.dispatchEvent(new view.Event("input", { bubbles: true }));
  this.dispatchEvent(new view.Event("change", { bubbles: true }));
  return "selected";
}`;

/** One DOM click, used only for a declared form submission. */
export const CLICK_ONCE = `function() {
  this.click();
}`;

export const CAN_CLICK = `function() {
  return this.nodeType === 1 && this.isConnected && typeof this.click === "function";
}`;
