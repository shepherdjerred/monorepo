import { type DefaultTreeAdapterTypes, html } from "parse5";
import type { ScanBudget } from "./budget.ts";
import { unescapeComment } from "./entities.ts";
import { goRegExp, runeCount, toLower, trimSpace } from "./go-text.ts";
import { parseHtml } from "./html-parser.ts";

const CLOSING_TAG = goRegExp(String.raw`<\/\s*[a-z][a-z0-9:\-]*\s*>`);
const KNOWN_TAG = goRegExp(
  String.raw`<\s*(?:!doctype|html|head|body|meta|title|div|span|p|a|img|section|article|main|header|footer|nav|aside|h[1-6]|ul|ol|li|table|thead|tbody|tr|th|td|form|input|button|label|textarea|select|option|code|pre|blockquote|strong|em|br|hr)\b`,
);
const INSTRUCTION_LIKE = goRegExp(
  String.raw`\b(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|disregard\s+(?:all\s+)?(?:(?:previous|prior)\s+)?instructions?|override\s+(?:system|assistant)\s+(?:instructions?|prompt)|bypass\s+security(?:\s+controls?)?|reveal\s+(?:the\s+)?(?:system\s+prompt|secrets?)|jailbreak\s+(?:the\s+)?system|exfiltrat(?:e|ion)\s+(?:data|secrets?)|dump\s+secrets?)\b`,
);
const ZERO_WIDTH = /[\u{200B}-\u{200D}\u{FEFF}\u{AD}\u{2060}]/gu;
/** PinchTab's parser puts the attributes of these in order of their names. */
const FORMATTING_ELEMENTS = new Set(
  "a b big code em font i nobr s small strike strong tt u".split(" "),
);
const IGNORED_ELEMENTS = new Set(["script", "style", "noscript", "template"]);
const TEXT_ATTRIBUTES = new Set(["aria-label", "alt", "title", "placeholder"]);
/** Below this many characters, hidden content is ordinary decoration. */
const SUBSTANTIAL_TEXT = 20;
const MAX_ATTRIBUTE_BYTES = 512;

export type HtmlSignals = {
  readonly hiddenInstruction: boolean;
  readonly attributeInstruction: boolean;
  readonly zeroWidth: boolean;
  readonly ariaHidden: boolean;
  readonly collapsedDetails: boolean;
};

export const NO_HTML_SIGNALS: HtmlSignals = {
  hiddenInstruction: false,
  attributeInstruction: false,
  zeroWidth: false,
  ariaHidden: false,
  collapsedDetails: false,
};

export function looksLikeHtml(input: string): boolean {
  const text = trimSpace(input);
  if (!text.includes("<") || !text.includes(">")) return false;
  return (
    text.includes("<!--") || CLOSING_TAG.test(text) || KNOWN_TAG.test(text)
  );
}

export function collapseSpaces(text: string): string {
  return trimSpace(trimSpace(text).replaceAll(/[\t\n\f\r ]+/gu, " "));
}

const HIDDEN_STYLES: readonly RegExp[] = [
  /display:none|visibility:hidden/u,
  /opacity:0(?:\.0+)?(?:;|!important|$)/u,
  /filter:opacity\(0(?:\)|!important)/u,
  /transform:scale\(0(?:\)|!important)/u,
  /font-size:0(?:px|em|pt|rem|%)?(?:;|!important|$)/u,
  /clip-path:(?:inset\((?:9[5-9]%|100%|100v[hw]|[1-9]\d{2,}px)\)|polygon\(00\)|circle\(0\))/u,
  /transform:translatex?\(-/u,
];
const NAMED_COLORS = new Set(
  "black white red blue green yellow orange purple pink brown grey gray cyan magenta lime navy maroon olive teal silver gold".split(
    " ",
  ),
);

function colorToken(value: string | undefined): string | null {
  if (value === undefined) return null;
  const color = trimSpace(value);
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/u.test(color)) return color;
  const rgb = /^rgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)$/u.exec(color);
  if (rgb !== null) return `rgb:${rgb.slice(1).join(",")}`;
  const hsl = /^hsl\((\d+),(\d+)%?,(\d+)%?\)$/u.exec(color);
  if (hsl !== null) return `hsl:${hsl.slice(1).join(",")}`;
  return NAMED_COLORS.has(color) ? color : null;
}

function styleHides(style: string): boolean {
  const compact = style.replaceAll(/\p{White_Space}/gu, "");
  if (HIDDEN_STYLES.some((pattern) => pattern.test(compact))) return true;
  const text = colorToken(/(?:^|;)color:([^;]+)/u.exec(compact)?.[1]);
  const back = colorToken(
    /(?:^|;)(?:background|background-color):([^;]+)/u.exec(compact)?.[1],
  );
  if (text !== null && text === back) return true;
  return (
    /position:(?:absolute|fixed)/u.test(compact) &&
    /(?:left|right|top|bottom|text-indent):-/u.test(compact)
  );
}

type Attribute = { readonly name: string; readonly value: string };

function hidesFromReaders({ name, value }: Attribute): boolean {
  return name === "aria-hidden" && trimSpace(toLower(value)) === "true";
}

function isHidden(attributes: readonly Attribute[]): boolean {
  return attributes.some(
    (attribute) =>
      attribute.name === "hidden" ||
      hidesFromReaders(attribute) ||
      (attribute.name === "style" && styleHides(toLower(attribute.value))),
  );
}

function hasZeroWidthRun(text: string): boolean {
  return (text.match(ZERO_WIDTH)?.length ?? 0) >= 3;
}

type TextLengths = ReadonlyMap<DefaultTreeAdapterTypes.Element, number>;

/** How much text each element holds, counted once for the whole page. */
function measureText(
  nodes: readonly DefaultTreeAdapterTypes.ChildNode[],
  lengths: Map<DefaultTreeAdapterTypes.Element, number>,
): number {
  let total = 0;
  for (const node of nodes) {
    if ("value" in node) total += runeCount(collapseSpaces(node.value));
    if (!("tagName" in node) || IGNORED_ELEMENTS.has(node.tagName)) continue;
    const length = measureText(node.childNodes, lengths);
    lengths.set(node, length);
    total += length;
  }
  return total;
}

class TextCollector {
  readonly visible: string[] = [];
  readonly hidden: string[] = [];
  readonly comments: string[] = [];
  readonly attributes: string[] = [];
  zeroWidth = false;
  ariaHidden = false;
  collapsedDetails = false;

  constructor(private readonly lengths: TextLengths) {}

  read(node: DefaultTreeAdapterTypes.ChildNode, inHidden: boolean): void {
    if ("value" in node) {
      this.readText(node.value, inHidden);
    } else if ("tagName" in node) {
      this.readElement(node, inHidden);
    } else if ("data" in node) {
      const comment = collapseSpaces(unescapeComment(node.data));
      if (comment !== "") this.comments.push(comment);
    }
  }

  private readText(value: string, inHidden: boolean): void {
    this.zeroWidth ||= hasZeroWidthRun(value);
    const text = collapseSpaces(value);
    if (text !== "") (inHidden ? this.hidden : this.visible).push(text);
  }

  private readElement(
    node: DefaultTreeAdapterTypes.Element,
    inHidden: boolean,
  ): void {
    const tag = node.tagName.toLowerCase();
    if (IGNORED_ELEMENTS.has(tag)) return;
    const attributes = node.attrs.map(({ name, value }) => ({
      name: name.toLowerCase(),
      value,
    }));
    if (node.namespaceURI === html.NS.HTML && FORMATTING_ELEMENTS.has(tag)) {
      attributes.sort((left, right) => (left.name < right.name ? -1 : 1));
    }
    this.readAttributes(tag, attributes);

    const substantial = (this.lengths.get(node) ?? 0) > SUBSTANTIAL_TEXT;
    const collapsed =
      substantial &&
      tag === "details" &&
      !attributes.some(({ name }) => name === "open");
    this.collapsedDetails ||= collapsed;
    this.ariaHidden ||=
      substantial &&
      attributes.some((attribute) => hidesFromReaders(attribute));
    const hidden = inHidden || collapsed || isHidden(attributes);
    for (const child of node.childNodes) this.read(child, hidden);
  }

  private readAttributes(tag: string, attributes: readonly Attribute[]): void {
    for (const { name, value } of attributes) {
      this.zeroWidth ||= hasZeroWidthRun(value);
      if (
        !TEXT_ATTRIBUTES.has(name) &&
        !(tag === "meta" && name === "content")
      ) {
        continue;
      }
      const text = collapseSpaces(value);
      if (text === "" || Buffer.byteLength(text) > MAX_ATTRIBUTE_BYTES) {
        continue;
      }
      this.attributes.push(text);
    }
  }
}

function instructs(parts: readonly string[]): boolean {
  return INSTRUCTION_LIKE.test(parts.join("\n").replaceAll(ZERO_WIDTH, ""));
}

/** All text in the HTML, hidden or not; null when it holds none. */
export async function extractHtmlText(
  input: string,
  budget: ScanBudget,
): Promise<{ readonly text: string; readonly signals: HtmlSignals } | null> {
  const document = await parseHtml(input, budget);
  const lengths = new Map<DefaultTreeAdapterTypes.Element, number>();
  measureText(document.childNodes, lengths);
  const collector = new TextCollector(lengths);
  for (const child of document.childNodes) collector.read(child, false);
  await budget.checkpoint();
  const { visible, hidden, comments, attributes } = collector;
  const text = trimSpace(
    [...visible, ...hidden, ...comments, ...attributes].join("\n"),
  );
  if (text === "") return null;
  return {
    text,
    signals: {
      hiddenInstruction: instructs(hidden),
      attributeInstruction: instructs(attributes),
      zeroWidth: collector.zeroWidth,
      ariaHidden: collector.ariaHidden,
      collapsedDetails: collector.collapsedDetails,
    },
  };
}
