import type { TextRef } from "@scout-for-lol/data/tips/output/champion-tips.ts";

export type TipTextSegment =
  | { type: "text"; start: number; text: string }
  | {
      type: "ref";
      start: number;
      text: string;
      ref: TextRef;
      /** The same `{kind, key}` was already named earlier in this text. */
      repeat: boolean;
    };

/**
 * Cuts a generated text into plain runs and referenced phrases, in order.
 *
 * The output schema only promises a non-empty span; the generator's validator
 * and the CI check (`fileIssues`) promise that each span lies inside its text
 * and that none overlap. A span that breaks the second promise is a broken
 * contract, not something to render around, so it throws instead of dropping
 * or clipping the phrase. References may arrive in any order. A reference to
 * an entity the text already named is marked `repeat`.
 */
export function splitTipText(
  text: string,
  refs: readonly TextRef[],
): TipTextSegment[] {
  const ordered = refs.toSorted((left, right) => left.start - right.start);
  const segments: TipTextSegment[] = [];
  const named = new Set<string>();
  let cursor = 0;
  for (const ref of ordered) {
    const label = `${ref.kind}/${ref.key} (${ref.start.toString()}-${ref.end.toString()})`;
    if (ref.end > text.length) {
      throw new Error(
        `Tip reference ${label} runs past the ${text.length.toString()} characters of "${text}"`,
      );
    }
    if (ref.start < cursor) {
      throw new Error(
        `Tip reference ${label} overlaps the one before it in "${text}"`,
      );
    }
    if (ref.start > cursor) {
      segments.push({
        type: "text",
        start: cursor,
        text: text.slice(cursor, ref.start),
      });
    }
    const entity = `${ref.kind}/${ref.key}`;
    segments.push({
      type: "ref",
      start: ref.start,
      text: text.slice(ref.start, ref.end),
      ref,
      repeat: named.has(entity),
    });
    named.add(entity);
    cursor = ref.end;
  }
  if (cursor < text.length) {
    segments.push({ type: "text", start: cursor, text: text.slice(cursor) });
  }
  return segments;
}

/** Punctuation that belongs to the word before it: a clause or sentence end. */
const TRAILING_PUNCTUATION = /^[;,.:!?)\]"'’”]+/;

export type TipTextPiece =
  | { type: "text"; start: number; text: string }
  | {
      type: "ref";
      start: number;
      text: string;
      ref: TextRef;
      repeat: boolean;
      /** The punctuation straight after the phrase, to keep on its line. */
      trailing: string;
    };

/**
 * `splitTipText`, with the punctuation that follows a referenced phrase moved
 * onto the phrase. A trigger is an atomic inline, so a browser may break the
 * line between it and a ";" or "," that follows; the renderer keeps the phrase
 * and that punctuation together.
 */
export function pieceTipText(
  text: string,
  refs: readonly TextRef[],
): TipTextPiece[] {
  const pieces: TipTextPiece[] = [];
  for (const segment of splitTipText(text, refs)) {
    const before = pieces.at(-1);
    if (segment.type === "ref") {
      pieces.push({ ...segment, trailing: "" });
      continue;
    }
    const punctuation = TRAILING_PUNCTUATION.exec(segment.text)?.[0] ?? "";
    if (punctuation === "" || before?.type !== "ref" || before.repeat) {
      pieces.push(segment);
      continue;
    }
    before.trailing = punctuation;
    const rest = segment.text.slice(punctuation.length);
    if (rest !== "") {
      pieces.push({
        type: "text",
        start: segment.start + punctuation.length,
        text: rest,
      });
    }
  }
  return pieces;
}
