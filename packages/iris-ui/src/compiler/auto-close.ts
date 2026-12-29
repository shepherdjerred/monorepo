import { LOWERCASE_SVG_TAG_MAP } from "@shepherdjerred/iris-protocol/ui-nodes";

type TagScanResult = {
  readonly completed: string;
  readonly openTags: readonly string[];
};

const TAG_NAME_RE = /^([A-Za-z][A-Za-z0-9]*)/u;
const LOWERCASE_SVG_TAGS = Object.keys(LOWERCASE_SVG_TAG_MAP);

function isTrackableJsxTag(tagName: string): boolean {
  const first = tagName[0];
  if (first !== undefined && first >= "A" && first <= "Z") return true;
  return Object.hasOwn(LOWERCASE_SVG_TAG_MAP, tagName);
}

function isSvgTagPrefix(tagName: string): boolean {
  return LOWERCASE_SVG_TAGS.some((tag) => tag.startsWith(tagName));
}

function findTagEnd(source: string, startIndex: number): number {
  let quote: string | null = null;
  let braceDepth = 0;

  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote !== null) {
      if (ch === quote && source[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth -= 1;
    } else if (ch === ">" && braceDepth === 0) {
      return i;
    }
  }
  return -1;
}

function updateTagStack(
  openTags: string[],
  tagName: string,
  isClosing: boolean,
  isSelfClosing: boolean,
): void {
  if (isClosing) {
    const popIdx = openTags.lastIndexOf(tagName);
    if (popIdx !== -1) openTags.splice(popIdx);
    return;
  }
  if (!isSelfClosing) {
    openTags.push(tagName);
  }
}

function processTagAt(
  source: string,
  lt: number,
  openTags: string[],
): number | "truncated" {
  const rest = source.slice(lt + 1);
  if (rest.startsWith(">")) {
    openTags.push("");
    return lt + 2;
  }
  if (rest.startsWith("/>")) {
    updateTagStack(openTags, "", true, false);
    return lt + 3;
  }

  const isClosing = rest.startsWith("/");
  const nameMatch = TAG_NAME_RE.exec(isClosing ? rest.slice(1) : rest);
  const tagName = nameMatch?.[1];
  if (tagName === undefined) return lt + 1;

  const trackable = isTrackableJsxTag(tagName);
  if (!trackable && !isSvgTagPrefix(tagName)) return lt + 1;

  const endIdx = findTagEnd(source, lt + 1);
  if (endIdx === -1) return "truncated";
  if (!trackable) return lt + 1;

  const isSelfClosing = source.slice(lt, endIdx + 1).endsWith("/>");
  updateTagStack(openTags, tagName, isClosing, isSelfClosing);
  return endIdx + 1;
}

function scanJsxTags(source: string): TagScanResult {
  const openTags: string[] = [];
  let cursor = 0;

  while (cursor < source.length) {
    const lt = source.indexOf("<", cursor);
    if (lt === -1) break;
    const next = processTagAt(source, lt, openTags);
    if (next === "truncated") {
      return { completed: source.slice(0, lt), openTags };
    }
    cursor = next;
  }

  return { completed: source, openTags };
}

/**
 * Strips any truncated trailing JSX tag/expression from a streaming chunk and
 * synthetically appends missing closing tags so partial widgets render smoothly.
 */
export function autoCloseStreamingJsx(source: string): string {
  const trimmed = source.trim();
  if (trimmed === "" || !trimmed.includes("<")) return "";

  const { completed, openTags } = scanJsxTags(trimmed);
  const tailClean = completed.replace(/\{[^{}]*$/u, "").trimEnd();
  if (tailClean === "") return "";

  const closers = [...openTags]
    .reverse()
    .map((tag) => (tag === "" ? "</>" : `</${tag}>`))
    .join("");
  return `${tailClean}${closers}`;
}
