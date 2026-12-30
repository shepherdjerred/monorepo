/** Quoted names. A quote of more than 200 characters holds text, not a name. */
const QUOTED = [
  /"[^"\n]{1,200}"/gu,
  /`[^`\n]{1,200}`/gu,
  /\u{201C}[^\u{201D}\n]{1,200}\u{201D}/gu,
  /\u{2018}[^\u{2019}\n]{1,200}\u{2019}/gu,
  // An apostrophe inside a word (`can't`) does not open or close a quote.
  /\B'[^'\n]{1,200}'\B/gu,
];

const RETAINED_WORKER_NAME = /\b(delivery-wf-retained-)[a-f0-9]{8,}\b/giu;

export function normalizeRetainedWorkerNames(raw: string): string {
  return raw.replaceAll(RETAINED_WORKER_NAME, "$1<id>");
}

/**
 * Replaces the parts of a message that change between occurrences of one
 * error: times, URLs, quoted names, IDs and numbers. Codes such as `P2028` stay.
 */
export function messagePattern(raw: string): string {
  let text = normalizeRetainedWorkerNames(raw)
    .replaceAll(
      /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/gu,
      "<ts>",
    )
    .replaceAll(/\bhttps?:\/\/[^\s"'`<>)+]+/giu, "<url>");
  for (const quoted of QUOTED) text = text.replaceAll(quoted, "<name>");
  return text
    .replaceAll(
      /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/giu,
      "<id>",
    )
    .replaceAll(/\b0x[\da-f]+\b/giu, "<id>")
    .replaceAll(/\b(?=\d*[a-f])(?=[a-f]*\d)[\da-f]{7,}\b/giu, "<id>")
    .replaceAll(/\b(?=[a-z]*\d)(?=\d*[a-z])[\da-z]{16,}\b/giu, "<id>")
    .replaceAll(/(?<![\w.])\d+(?:[.,:]\d+)*(?=[a-z%]{0,3}(?!\w))/giu, "<num>")
    .replaceAll(/\s+/gu, " ")
    .trim();
}
