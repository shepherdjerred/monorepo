type TermOccurrence = Readonly<{
  term: string;
  position: number;
}>;

export type MatchingWindow = Readonly<{
  coverage: number;
  span: number;
  start: number;
  end: number;
}>;

export function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replaceAll(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function collectTermOccurrences(
  value: string,
  queryTermSet: ReadonlySet<string>,
): TermOccurrence[] {
  const termOccurrences: TermOccurrence[] = [];
  for (const match of value.matchAll(/[\p{L}\p{N}]+/gu)) {
    const term = normalize(match[0]);
    if (queryTermSet.has(term)) {
      termOccurrences.push({ term, position: match.index });
    }
    for (const component of term.matchAll(/\p{L}+|\p{N}+/gu)) {
      if (component[0] !== term && queryTermSet.has(component[0])) {
        termOccurrences.push({
          term: component[0],
          position: match.index + component.index,
        });
      }
    }
  }
  return termOccurrences;
}

function decrementWindowTermCount(
  counts: Map<string, number>,
  term: string,
): boolean {
  const count = counts.get(term);
  if (count === undefined) {
    throw new Error("matching window must count its left occurrence");
  }
  if (count === 1) {
    counts.delete(term);
    return true;
  }
  counts.set(term, count - 1);
  return false;
}

export function matchingWindow(
  value: string,
  queryTerms: readonly string[],
): MatchingWindow | undefined {
  const termOccurrences = collectTermOccurrences(value, new Set(queryTerms));
  if (termOccurrences.length === 0) return undefined;

  const coverage = new Set(termOccurrences.map((occurrence) => occurrence.term))
    .size;
  const counts = new Map<string, number>();
  let coveredTerms = 0;
  let leftIndex = 0;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestStart = 0;
  let bestEnd = 0;

  for (const right of termOccurrences) {
    const rightCount = counts.get(right.term) ?? 0;
    if (rightCount === 0) coveredTerms += 1;
    counts.set(right.term, rightCount + 1);

    while (coveredTerms === coverage) {
      const left = termOccurrences[leftIndex];
      if (left === undefined) {
        throw new Error("matching window must have a left occurrence");
      }
      const span = right.position - left.position;
      if (span < bestSpan) {
        bestSpan = span;
        bestStart = left.position;
        bestEnd = right.position + right.term.length;
      }
      if (decrementWindowTermCount(counts, left.term)) coveredTerms -= 1;
      leftIndex += 1;
    }
  }

  return { coverage, span: bestSpan, start: bestStart, end: bestEnd };
}
