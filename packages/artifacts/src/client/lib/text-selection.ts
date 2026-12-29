import type { AnchorAdapter, ViewerMode } from "#client/viewers/types.ts";
import {
  clamp,
  contains,
  contentAnchor,
  contentAnchorToClient,
  type Point,
  type Rect,
} from "./geometry.ts";
import type { Pin } from "./pins.ts";
import {
  buildTextAnchorPayload,
  findTextMatches,
  mergeHighlightRects,
  type TextAnchor,
} from "./text-selection-match.ts";

type SelectionAnchorResult = {
  readonly anchor: TextAnchor;
  readonly at: Point;
  readonly rect: Rect;
};
export type SelectionDraft = {
  readonly anchor: TextAnchor;
  readonly pos: { readonly left: number; readonly top: number };
};
export type ThreadHighlight = {
  readonly threadId: string;
  readonly quote: string;
  readonly selected: boolean;
  readonly resolved: boolean;
  readonly rects: readonly Rect[];
};
const BLOCK_TAGS = new Set(
  "ADDRESS ARTICLE ASIDE BLOCKQUOTE BR DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL".split(
    " ",
  ),
);
const SKIP_ANCESTOR =
  "script, style, noscript, [hidden], [data-workbook-embed]";
const MATHML = ".katex-mathml";
const ENTITY_SOURCE = "a[data-entity-source]";
const CONTROL_SEL = 'input, textarea, select, button, [contenteditable="true"]';

type TextRun = {
  readonly node: Text;
  readonly start: number;
  readonly end: number;
  readonly compacted: boolean;
};
type TextIndex = {
  readonly fullText: string;
  readonly runs: readonly TextRun[];
};
function rangeRect(range: Range): Rect | null {
  const box = [range.getBoundingClientRect(), ...range.getClientRects()].find(
    (r) => r.width > 0 || r.height > 0,
  );
  return box === undefined
    ? null
    : { left: box.left, top: box.top, width: box.width, height: box.height };
}
function textBlock(
  container: HTMLElement,
  element: HTMLElement | null,
): HTMLElement {
  let block = element;
  while (
    block !== null &&
    block !== container &&
    !BLOCK_TAGS.has(block.tagName)
  )
    block = block.parentElement;
  return block ?? container;
}

function collectTextRuns(
  container: HTMLElement,
  mode: "visible" | "legacy",
): TextIndex {
  const walker = container.ownerDocument.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT,
  );
  const runs: TextRun[] = [];
  let fullText = "";
  let lastBlock: HTMLElement | null = null;
  const skip =
    mode === "legacy" ? SKIP_ANCESTOR : `${SKIP_ANCESTOR}, ${MATHML}`;
  for (let cur = walker.nextNode(); cur !== null; cur = walker.nextNode()) {
    if (
      !(cur instanceof Text) ||
      cur.data.length === 0 ||
      cur.parentElement?.closest(skip) !== null
    )
      continue;
    const block = textBlock(container, cur.parentElement);
    if (lastBlock !== null && block !== lastBlock && fullText.length > 0)
      fullText += "\n";
    lastBlock = block;
    const source =
      mode === "legacy"
        ? cur.parentElement.closest<HTMLElement>(ENTITY_SOURCE)?.dataset[
            "entitySource"
          ]
        : undefined;
    const text = source ?? cur.data;
    runs.push({
      node: cur,
      start: fullText.length,
      end: fullText.length + text.length,
      compacted: source !== undefined,
    });
    fullText += text;
  }
  return { fullText, runs };
}
function offsetsToRange(
  runs: readonly TextRun[],
  s: number,
  e: number,
  doc: Document,
): Range | null {
  const sRun = runs.find((run) => run.end > s);
  const eRun = runs.findLast((run) => run.start < e);
  if (sRun === undefined || eRun === undefined) return null;
  const range = doc.createRange();
  range.setStart(sRun.node, sRun.compacted ? 0 : Math.max(0, s - sRun.start));
  range.setEnd(
    eRun.node,
    eRun.compacted
      ? eRun.node.length
      : Math.min(eRun.node.length, e - eRun.start),
  );
  return range;
}
function inControl(node: Node, container: HTMLElement): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  const ctrl = el?.closest(CONTROL_SEL) ?? null;
  return ctrl !== null && container.contains(ctrl);
}

function textOffset(index: TextIndex, range: Range, atStart: boolean): number {
  const point = range.cloneRange();
  point.collapse(atStart);
  for (const run of index.runs) {
    if (point.startContainer === run.node) return run.start + point.startOffset;
    if (point.comparePoint(run.node, 0) >= 0) return run.start;
  }
  return index.fullText.length;
}

export function extractSelectionAnchor(
  container: HTMLElement,
  selection: Selection,
  entryPath: string,
): SelectionAnchorResult | null {
  if (selection.isCollapsed || selection.rangeCount === 0) return null;
  const r = selection.getRangeAt(0);
  if (
    !container.contains(r.startContainer) ||
    !container.contains(r.endContainer) ||
    inControl(r.startContainer, container) ||
    inControl(r.endContainer, container)
  )
    return null;
  const index = collectTextRuns(container, "visible");
  const start = textOffset(index, r, true);
  const end = textOffset(index, r, false);
  const selectedText = index.fullText.slice(start, end);
  const rect = selectedText.trim().length > 0 ? rangeRect(r) : null;
  if (rect === null) return null;
  const anchor = buildTextAnchorPayload({
    entryPath,
    preText: index.fullText.slice(0, start),
    selectedText,
    postText: index.fullText.slice(end),
    y: rect.top - container.getBoundingClientRect().top,
  });
  return anchor === null
    ? null
    : { anchor, at: { x: rect.left + rect.width / 2, y: rect.top }, rect };
}

function resolveRangeFromIndex(
  index: TextIndex,
  container: HTMLElement,
  anchor: Pick<TextAnchor, "quote" | "prefix" | "suffix" | "y">,
): Range | null {
  const matches = findTextMatches(index.fullText, anchor);
  const best = matches[0];
  if (best === undefined) return null;
  const tied = matches.filter((c) => c.score === best.score);
  const doc = container.ownerDocument;
  const primary = offsetsToRange(index.runs, best.start, best.end, doc);
  if (tied.length === 1 || anchor.y === undefined) return primary;
  const top0 = container.getBoundingClientRect().top;
  let closest = primary;
  let minDist = Number.POSITIVE_INFINITY;
  for (const cand of tied) {
    const r = offsetsToRange(index.runs, cand.start, cand.end, doc);
    const rect = r === null ? null : rangeRect(r);
    const dist = rect === null ? minDist : Math.abs(rect.top - top0 - anchor.y);
    if (dist < minDist) {
      minDist = dist;
      closest = r;
    }
  }
  return closest;
}
export function findTextMatchRange(
  container: HTMLElement,
  anchor: Pick<TextAnchor, "quote" | "prefix" | "suffix" | "y">,
): Range | null {
  return textRangeMatcher(container)(anchor);
}

function textRangeMatcher(container: HTMLElement) {
  const index = collectTextRuns(container, "visible");
  let sourceIndex: TextIndex | undefined;
  return (anchor: Pick<TextAnchor, "quote" | "prefix" | "suffix" | "y">) => {
    const rendered = resolveRangeFromIndex(index, container, anchor);
    if (
      rendered !== null ||
      container.querySelector(`${ENTITY_SOURCE}, ${MATHML}`) === null
    )
      return rendered;
    // Older pins may quote full URLs and KaTeX's visually hidden MathML.
    sourceIndex ??= collectTextRuns(container, "legacy");
    return resolveRangeFromIndex(sourceIndex, container, anchor);
  };
}
export function computeThreadHighlights(
  container: HTMLElement,
  layer: HTMLElement,
  pins: readonly Pin[],
  selectedId: string | null,
): readonly ThreadHighlight[] {
  const textPins = pins.flatMap((p) =>
    p.anchor.type === "text" ? [{ ...p, anchor: p.anchor }] : [],
  );
  if (textPins.length === 0) return [];
  const matchRange = textRangeMatcher(container);
  const lr = layer.getBoundingClientRect();
  const out: ThreadHighlight[] = [];
  for (const p of textPins) {
    const range = matchRange(p.anchor);
    if (range === null) continue;
    const rects = mergeHighlightRects(
      [...range.getClientRects()].map((r) => ({
        left: r.left - lr.left,
        top: r.top - lr.top,
        width: r.width,
        height: r.height,
      })),
    );
    if (rects.length > 0)
      out.push({
        threadId: p.id,
        quote: p.anchor.quote,
        selected: p.id === selectedId,
        resolved: p.state === "resolved",
        rects,
      });
  }
  return out;
}

function matchRect(c: HTMLElement, a: TextAnchor): Rect | null {
  const r = findTextMatchRange(c, a);
  return r === null ? null : rangeRect(r);
}
export function createMarkdownAnchorAdapter(opts: {
  readonly entryPath: string;
  readonly mode: ViewerMode;
  readonly getContent: () => HTMLElement | null;
  readonly getScroller: () => HTMLElement | null;
}): AnchorAdapter {
  return {
    toAnchor(point) {
      const r = opts.getContent()?.getBoundingClientRect() ?? null;
      return r !== null && contains(r, point)
        ? contentAnchor(opts.entryPath, r, point)
        : null;
    },
    toClient(anchor) {
      const c = opts.getContent();
      if (c === null) return null;
      if (anchor.type === "doc")
        return contentAnchorToClient(anchor, c.getBoundingClientRect());
      if (opts.mode === "focus" || anchor.type !== "text") return null;
      const rect = matchRect(c, anchor);
      if (rect !== null) return { x: rect.left + rect.width, y: rect.top };
      const box = c.getBoundingClientRect();
      return anchor.y === undefined
        ? null
        : { x: box.left + box.width * 0.5, y: box.top + anchor.y };
    },
    reveal(anchor) {
      const c = opts.getContent();
      const s = opts.getScroller();
      if (c === null || s === null) return;
      if (anchor.type === "doc") {
        const k = c.getBoundingClientRect().width / anchor.docWidth;
        s.scrollTo({ top: Math.max(0, anchor.y * k - 120) });
      } else if (anchor.type === "text") {
        const rect = matchRect(c, anchor);
        const top =
          rect === null
            ? anchor.y === undefined
              ? null
              : anchor.y - 120
            : s.scrollTop + rect.top - s.getBoundingClientRect().top - 120;
        if (top !== null)
          s.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
    },
  };
}
export function observeTextSelection(opts: {
  readonly entryPath: string;
  readonly getContent: () => HTMLElement | null;
  readonly getShell: () => HTMLElement | null;
  readonly onDraft: (draft: SelectionDraft | null) => void;
}): () => void {
  let dragging = false;
  let rafId = 0;
  const sync = (): void => {
    const c = opts.getContent();
    const s = opts.getShell();
    const sel = globalThis.getSelection();
    const ext =
      c && s && sel ? extractSelectionAnchor(c, sel, opts.entryPath) : null;
    if (ext === null || s === null) {
      opts.onDraft(null);
      return;
    }
    const sr = s.getBoundingClientRect();
    const left = clamp(ext.at.x - sr.left, 56, Math.max(56, sr.width - 56));
    const top = Math.max(40, ext.rect.top - sr.top - 8);
    opts.onDraft({ anchor: ext.anchor, pos: { left, top } });
  };
  const onDown = (e: Event): void => {
    if (e.target instanceof Element && e.target.closest(".ar-sel-comment-btn"))
      return;
    const c = opts.getContent();
    if (c && e.target instanceof Node && c.contains(e.target)) dragging = true;
    opts.onDraft(null);
  };
  const onUp = (): void => {
    if (!dragging) return;
    dragging = false;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(sync);
  };
  const onPassive = (): void => {
    if (!dragging) sync();
  };
  const pairs: readonly (readonly [string, (e: Event) => void])[] = [
    ["mousedown", onDown],
    ["mouseup", onUp],
    ["keyup", onPassive],
    ["selectionchange", onPassive],
  ];
  for (const [ev, fn] of pairs) document.addEventListener(ev, fn);
  return () => {
    cancelAnimationFrame(rafId);
    for (const [ev, fn] of pairs) document.removeEventListener(ev, fn);
  };
}
