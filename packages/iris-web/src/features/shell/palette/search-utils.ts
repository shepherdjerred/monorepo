const MARK_START = "\u{E000}";
const MARK_END = "\u{E001}";

export type MessageSearchHit = {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly archived: boolean;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly createdAt: string;
  readonly snippet: string;
};

export type SnippetSegment = {
  readonly offset: number;
  readonly text: string;
  readonly mark: boolean;
};

export type GroupedMessageHits = {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly sessionKind: "home" | "topic";
  readonly archived: boolean;
  readonly primaryHit: MessageSearchHit;
  readonly extraHits: readonly MessageSearchHit[];
  readonly totalMatches: number;
};

/**
 * Strips noisy raw Markdown syntax from FTS5 snippets while preserving
 * `\u{E000}...\u{E001}` match highlight markers.
 */
export function cleanMarkdownSnippet(raw: string): string {
  return raw
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]\s]+)$/u, "$1")
    .replaceAll(/`{1,3}/gu, "")
    .replaceAll(/\*{1,3}|_{2,3}|~~/gu, "")
    .replaceAll(/(?:^|\s)#{1,6}\s+/gu, " ")
    .replaceAll(/(?:^|\s)>\s+/gu, " ")
    .replaceAll(/(?:^|\s)[-•]\s+(?=[A-Za-z0-9"'(\u{E000}])/gu, " · ")
    .replaceAll(/\s+/gu, " ")
    .replace(/^\s*·\s*/u, "")
    .trim();
}

function pushSegment(
  segments: SnippetSegment[],
  offset: number,
  raw: string,
  mark: boolean,
): void {
  const text = raw.replaceAll(MARK_END, "");
  if (text !== "") segments.push({ offset, text, mark });
}

export function parseSnippetSegments(
  snippet: string,
): readonly SnippetSegment[] {
  const cleaned = cleanMarkdownSnippet(snippet);
  const segments: SnippetSegment[] = [];
  let offset = 0;
  for (const [idx, chunk] of cleaned.split(MARK_START).entries()) {
    if (idx === 0) {
      pushSegment(segments, offset, chunk, false);
    } else {
      const endIdx = chunk.indexOf(MARK_END);
      const marked = endIdx === -1 ? chunk : chunk.slice(0, endIdx);
      pushSegment(segments, offset, marked, true);
      if (endIdx !== -1) {
        pushSegment(
          segments,
          offset + endIdx + 1,
          chunk.slice(endIdx + 1),
          false,
        );
      }
    }
    offset += chunk.length + 1;
  }
  return segments;
}

export function formatRelativeHitDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return "";
  const now = new Date();
  const diffSec = Math.round((now.getTime() - parsed.getTime()) / 1000);
  if (diffSec < 60) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return rtf.format(-diffMin, "minute");
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return rtf.format(-diffHours, "hour");
  const diffDays = Math.round(diffHours / 24);
  if (diffDays < 7) return rtf.format(-diffDays, "day");
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    ...(parsed.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(parsed);
}

export function groupMessageHitsBySession(
  hits: readonly MessageSearchHit[],
): readonly GroupedMessageHits[] {
  const bySession = new Map<string, MessageSearchHit[]>();
  for (const hit of hits) {
    const existing = bySession.get(hit.sessionId);
    if (existing === undefined) bySession.set(hit.sessionId, [hit]);
    else existing.push(hit);
  }
  const groups: GroupedMessageHits[] = [];
  for (const sessionHits of bySession.values()) {
    const primary = sessionHits[0];
    if (primary === undefined) continue;
    groups.push({
      sessionId: primary.sessionId,
      sessionTitle: primary.sessionTitle,
      sessionKind: primary.sessionKind,
      archived: primary.archived,
      primaryHit: primary,
      extraHits: sessionHits.slice(1),
      totalMatches: sessionHits.length,
    });
  }
  return groups;
}
