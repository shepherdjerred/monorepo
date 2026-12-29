import { Children, isValidElement, type ReactNode } from "react";
import {
  CitationLink,
  normalizeCitationUrl,
  type CitationEntry,
} from "#src/markdown/citation-link.tsx";
import { parseFirstPartyLink } from "#src/markdown/first-party-links.ts";

const OPEN_PAREN_TAIL_RE = /\(\s*$/u;
const CLOSE_PAREN_HEAD_RE = /^\s*\)/u;
const CITATION_SEP_RE = /^[\s,;]*$/u;

function isCitationLinkElement(
  node: ReactNode,
  citationMap: ReadonlyMap<string, CitationEntry>,
  sanitizeUrl: (rawUrl: string) => string,
): boolean {
  if (!isValidElement<{ readonly href?: unknown }>(node)) return false;
  if (node.type === CitationLink) return true;
  if (typeof node.props.href !== "string") return false;
  const safeHref = sanitizeUrl(node.props.href);
  if (safeHref === "" || parseFirstPartyLink(safeHref) !== null) return false;
  return citationMap.has(normalizeCitationUrl(safeHref));
}

function findCitationRunEnd(
  items: readonly ReactNode[],
  start: number,
  citationMap: ReadonlyMap<string, CitationEntry>,
  sanitizeUrl: (rawUrl: string) => string,
): number {
  let end = start;
  while (end + 1 < items.length) {
    if (isCitationLinkElement(items[end + 1], citationMap, sanitizeUrl)) {
      end += 1;
      continue;
    }
    const sep = items[end + 1];
    if (
      typeof sep === "string" &&
      end + 2 < items.length &&
      CITATION_SEP_RE.test(sep) &&
      isCitationLinkElement(items[end + 2], citationMap, sanitizeUrl)
    ) {
      end += 2;
      continue;
    }
    break;
  }
  return end;
}

export function stripCitationParentheses(
  children: ReactNode,
  citationMap: ReadonlyMap<string, CitationEntry>,
  sanitizeUrl: (rawUrl: string) => string,
): ReactNode {
  if (citationMap.size === 0) return children;
  const items: ReactNode[] = Children.toArray(children);
  if (items.length < 3) return children;
  let changed = false;

  for (let i = 0; i < items.length; i += 1) {
    if (!isCitationLinkElement(items[i], citationMap, sanitizeUrl)) continue;
    const end = findCitationRunEnd(items, i, citationMap, sanitizeUrl);
    const prev = items[i - 1];
    const next = items[end + 1];
    if (
      typeof prev === "string" &&
      typeof next === "string" &&
      OPEN_PAREN_TAIL_RE.test(prev) &&
      CLOSE_PAREN_HEAD_RE.test(next)
    ) {
      items[i - 1] = prev.replace(OPEN_PAREN_TAIL_RE, "");
      items[end + 1] = next.replace(CLOSE_PAREN_HEAD_RE, "");
      changed = true;
    }
    i = end;
  }

  return changed ? items.filter((item) => item !== "") : children;
}
