import type { Anchor } from "@shepherdjerred/artifacts/contract";
import type { Rect } from "./geometry.ts";

export type TextAnchor = Extract<Anchor, { type: "text" }>;
export const MAX_QUOTE_LENGTH = 2000;
export const CONTEXT_LENGTH = 48;

type TextMatch = {
  readonly start: number;
  readonly end: number;
  readonly score: number;
};

function normalizeWhitespace(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim();
}

function clip(raw: string, fromEnd: boolean): string {
  const norm = normalizeWhitespace(raw);
  if (norm.length <= CONTEXT_LENGTH) return norm;
  return fromEnd
    ? norm.slice(-CONTEXT_LENGTH).trimStart()
    : norm.slice(0, CONTEXT_LENGTH).trimEnd();
}

export function buildTextAnchorPayload(opts: {
  readonly entryPath: string;
  readonly preText: string;
  readonly selectedText: string;
  readonly postText: string;
  readonly y?: number | undefined;
}): TextAnchor | null {
  const s = opts.selectedText;
  const trimmed = s.trim();
  if (trimmed.length === 0) return null;
  const lead = s.length - s.trimStart().length;
  const trail = s.length - s.trimEnd().length;
  const over = trimmed.length > MAX_QUOTE_LENGTH;
  const quote = over ? trimmed.slice(0, MAX_QUOTE_LENGTH).trimEnd() : trimmed;
  if (quote.length === 0) return null;
  const prefix = clip(opts.preText + s.slice(0, lead), true);
  const rest =
    (over ? trimmed.slice(quote.length) : "") + s.slice(s.length - trail);
  const suffix = clip(rest + opts.postText, false);
  const y =
    opts.y !== undefined && Number.isFinite(opts.y)
      ? Math.max(0, Math.round(opts.y))
      : undefined;
  return {
    type: "text",
    path: opts.entryPath,
    quote,
    ...(prefix.length > 0 ? { prefix } : {}),
    ...(suffix.length > 0 ? { suffix } : {}),
    ...(y === undefined ? {} : { y }),
  };
}

function buildNormalizedIndex(raw: string) {
  let text = "";
  const origStart: number[] = [];
  const origEnd: number[] = [];
  for (let i = 0; i < raw.length;) {
    const ws = i;
    while (i < raw.length && /\s/u.test(raw[i] ?? "")) i += 1;
    if (i > ws) {
      if (text.length > 0 && i < raw.length) {
        text += " ";
        origStart.push(ws);
        origEnd.push(i);
      }
      continue;
    }
    text += raw[i] ?? "";
    origStart.push(i);
    origEnd.push(i + 1);
    i += 1;
  }
  return { text, origStart, origEnd };
}

function sideScore(slice: string, exp: string | undefined, end: boolean) {
  const b = exp === undefined ? "" : normalizeWhitespace(exp);
  if (b.length === 0) return 0;
  const a = normalizeWhitespace(slice);
  let run = 0;
  let hits = 0;
  for (let i = 0, broken = false; i < Math.min(a.length, b.length); i += 1) {
    if (
      (end ? a[a.length - 1 - i] : a[i]) === (end ? b[b.length - 1 - i] : b[i])
    ) {
      hits += 1;
      if (!broken) run += 1;
    } else broken = true;
  }
  return run * 3 + hits;
}

function scoreContextMatch(opts: {
  readonly fullText: string;
  readonly start: number;
  readonly end: number;
  readonly prefix?: string | undefined;
  readonly suffix?: string | undefined;
}): number {
  const pw = Math.max(CONTEXT_LENGTH * 3, (opts.prefix?.length ?? 0) * 3);
  const sw = Math.max(CONTEXT_LENGTH * 3, (opts.suffix?.length ?? 0) * 3);
  const pre = opts.fullText.slice(Math.max(0, opts.start - pw), opts.start);
  const post = opts.fullText.slice(opts.end, opts.end + sw);
  return (
    sideScore(pre, opts.prefix, true) + sideScore(post, opts.suffix, false)
  );
}

export function findTextMatches(
  fullText: string,
  anchor: Pick<TextAnchor, "quote" | "prefix" | "suffix">,
): readonly TextMatch[] {
  const quote = anchor.quote.trim();
  if (quote.length === 0 || fullText.length === 0) return [];
  const scan = (
    hay: string,
    needle: string,
    map: (at: number) => readonly [number, number] | null,
    bonus: number,
  ): TextMatch[] => {
    const out: TextMatch[] = [];
    for (let from = 0; from <= hay.length - needle.length;) {
      const at = hay.indexOf(needle, from);
      if (at === -1) break;
      const span = map(at);
      if (span !== null) {
        const [start, end] = span;
        out.push({
          start,
          end,
          score: bonus + scoreContextMatch({ fullText, start, end, ...anchor }),
        });
      }
      from = at + 1;
    }
    return out.toSorted((a, b) => b.score - a.score || a.start - b.start);
  };
  const exact = scan(fullText, quote, (at) => [at, at + quote.length], 1000);
  if (exact.length > 0) return exact;
  const norm = normalizeWhitespace(quote);
  if (norm.length === 0) return [];
  const idx = buildNormalizedIndex(fullText);
  return scan(
    idx.text,
    norm,
    (at) => {
      const s = idx.origStart[at];
      const e = idx.origEnd[at + norm.length - 1];
      return s !== undefined && e !== undefined ? [s, e] : null;
    },
    0,
  );
}

export function findBestTextMatch(
  fullText: string,
  anchor: Pick<TextAnchor, "quote" | "prefix" | "suffix">,
): TextMatch | null {
  return findTextMatches(fullText, anchor)[0] ?? null;
}

export function mergeHighlightRects(rects: readonly Rect[]): Rect[] {
  const out: Rect[] = [];
  for (const r of rects
    .filter((v) => v.width >= 1 && v.height >= 1)
    .toSorted((a, b) => a.top - b.top || a.left - b.left)) {
    const i = out.findIndex(
      (c) =>
        Math.min(c.top + c.height, r.top + r.height) - Math.max(c.top, r.top) >=
          Math.min(c.height, r.height) * 0.5 &&
        r.left <= c.left + c.width + 1.5 &&
        c.left <= r.left + r.width + 1.5,
    );
    const p = out[i];
    if (p === undefined) {
      out.push(r);
      continue;
    }
    const left = Math.min(p.left, r.left);
    const top = Math.min(p.top, r.top);
    out[i] = {
      left,
      top,
      width: Math.max(p.left + p.width, r.left + r.width) - left,
      height: Math.max(p.top + p.height, r.top + r.height) - top,
    };
  }
  return out;
}
