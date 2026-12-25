import {
  defaultTreeAdapter,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
  html,
  InsertionMode,
  Parser,
  type Token,
  Tokenizer,
  TokenizerMode,
} from "parse5";
import { type ScanBudget, ScanLimitError } from "./budget.ts";

const { TAG_ID, TAG_NAMES } = html;
const MAX_OPEN_ELEMENTS = 512;
/** Reopened formatting tags can turn a short page into millions of elements. */
const MAX_ELEMENTS = 200_000;
const PARSE_CHUNK = 4096;

const FRAMESET_MODES = new Set([
  InsertionMode.IN_FRAMESET,
  InsertionMode.AFTER_FRAMESET,
  InsertionMode.AFTER_AFTER_FRAMESET,
]);
const RAW_TEXT = new Map<html.TAG_ID, Tokenizer["state"]>([
  [TAG_ID.IFRAME, TokenizerMode.RAWTEXT],
  [TAG_ID.NOEMBED, TokenizerMode.RAWTEXT],
  [TAG_ID.NOFRAMES, TokenizerMode.RAWTEXT],
  [TAG_ID.NOSCRIPT, TokenizerMode.RAWTEXT],
  [TAG_ID.PLAINTEXT, TokenizerMode.PLAINTEXT],
  [TAG_ID.SCRIPT, TokenizerMode.SCRIPT_DATA],
  [TAG_ID.STYLE, TokenizerMode.RAWTEXT],
  [TAG_ID.TEXTAREA, TokenizerMode.RCDATA],
  [TAG_ID.TITLE, TokenizerMode.RCDATA],
  [TAG_ID.XMP, TokenizerMode.RAWTEXT],
]);

type OpenElements = Parser<DefaultTreeAdapterMap>["openElements"];

/** What these tags close when they open inside a select. */
const CLOSE_IN_SELECT = new Map<html.TAG_ID, (open: OpenElements) => void>([
  [
    TAG_ID.INPUT,
    (open) => {
      open.popUntilTagNamePopped(TAG_ID.APPLET);
    },
  ],
  [
    TAG_ID.OPTION,
    (open) => {
      open.generateImpliedEndTagsWithExclusion(TAG_ID.OPTGROUP);
    },
  ],
  [
    TAG_ID.OPTGROUP,
    (open) => {
      open.generateImpliedEndTags();
    },
  ],
  [
    TAG_ID.HR,
    (open) => {
      if (open.hasInButtonScope(TAG_ID.P)) {
        open.generateImpliedEndTagsWithExclusion(TAG_ID.P);
        open.popUntilTagNamePopped(TAG_ID.P);
      }
      open.generateImpliedEndTags();
    },
  ],
]);

/** Splits up a page where PinchTab's tokenizer does. */
class PageTokenizer extends Tokenizer {
  constructor(
    parser: Parser<DefaultTreeAdapterMap>,
    private readonly inForeignContent: () => boolean,
  ) {
    super(parser.options, parser);
  }

  /** Reads CDATA in all foreign content, also inside an SVG `<title>`. */
  protected override _stateMarkupDeclarationOpen(codePoint: number): void {
    const { inForeignNode } = this;
    this.inForeignNode = this.inForeignContent();
    super._stateMarkupDeclarationOpen(codePoint);
    this.inForeignNode = inForeignNode;
  }

  /** Leaves a script's comment at `<<`, which can end the script sooner. */
  protected override _stateScriptDataEscapedLessThanSign(
    codePoint: number,
  ): void {
    if (/[/a-z]/iu.test(String.fromCodePoint(Math.max(0, codePoint)))) {
      super._stateScriptDataEscapedLessThanSign(codePoint);
      return;
    }
    this.state = TokenizerMode.SCRIPT_DATA;
    this._stateScriptData(codePoint);
  }
}

/**
 * Parses HTML into the same text as PinchTab's parser. The main difference is
 * `<select>`: parse5 follows the older rule, which drops most tags inside it,
 * and with them the text in their attributes. In Chrome it now holds any
 * content. `<applet>` nests the way a select does, and nothing here reads
 * element names that matter for it, so it stands in for one.
 */
class PageParser extends Parser<DefaultTreeAdapterMap> {
  constructor() {
    super({
      treeAdapter: {
        ...defaultTreeAdapter,
        onItemPush: () => {
          this.openCount += 1;
          // PinchTab's parser gives up here too, and so does its request.
          if (this.openCount > MAX_OPEN_ELEMENTS) {
            throw new ScanLimitError("the page's HTML is nested too deeply");
          }
          this.elementCount += 1;
          if (this.elementCount > MAX_ELEMENTS) {
            throw new ScanLimitError("the page's HTML has too many elements");
          }
        },
        onItemPop: () => {
          this.openCount -= 1;
        },
      },
    });
    this.tokenizer = new PageTokenizer(this, () => this.currentNotInHTML);
  }

  private openCount = 0;
  private elementCount = 0;

  override onStartTag(token: Token.TagToken): void {
    const tag = token.tagID;
    if (this.shouldProcessStartTagTokenInForeignContent(token)) {
      super.onStartTag(token);
    } else if (tag === TAG_ID.SELECT) {
      this.openSelect(token);
    } else {
      if (tag === TAG_ID.TEMPLATE) this.refuseForeignTemplate();
      if (this.isInSelect()) CLOSE_IN_SELECT.get(tag)?.(this.openElements);
      super.onStartTag(token);
      const raw = RAW_TEXT.get(tag);
      if (raw !== undefined && FRAMESET_MODES.has(this.insertionMode)) {
        this.tokenizer.state = raw;
      }
    }
  }

  override onEndTag(token: Token.TagToken): void {
    if (token.tagID !== TAG_ID.SELECT) {
      super.onEndTag(token);
      return;
    }
    token.tagID = TAG_ID.APPLET;
    token.tagName = TAG_NAMES.APPLET;
    if (this.currentNotInHTML) {
      super.onEndTag(token);
    } else if (this.isInSelect()) {
      this.openElements.generateImpliedEndTags();
      this.openElements.popUntilTagNamePopped(TAG_ID.APPLET);
    }
  }

  private isInSelect(): boolean {
    // parse5 answers yes for every tag while nothing is open yet.
    const { stackTop } = this.openElements;
    return stackTop >= 0 && this.openElements.hasInScope(TAG_ID.APPLET);
  }

  private openSelect(token: Token.TagToken): void {
    if (this.isInSelect()) {
      this.openElements.popUntilTagNamePopped(TAG_ID.APPLET);
      return;
    }
    token.tagID = TAG_ID.APPLET;
    token.tagName = TAG_NAMES.APPLET;
    super.onStartTag(token);
    if (this.openElements.currentTagId === TAG_ID.APPLET) {
      this.activeFormattingElements.clearToLastMarker();
    }
  }

  /** PinchTab stops reading at such a template, so it cannot vouch for more. */
  private refuseForeignTemplate(): void {
    const { items, stackTop } = this.openElements;
    const foreign = items
      .slice(0, stackTop + 1)
      .some(
        (item) => "namespaceURI" in item && item.namespaceURI !== html.NS.HTML,
      );
    if (foreign) {
      throw new ScanLimitError(
        "the page's HTML has a template inside SVG or MathML",
      );
    }
  }
}

export async function parseHtml(
  input: string,
  budget: ScanBudget,
): Promise<DefaultTreeAdapterTypes.Document> {
  const parser = new PageParser();
  for (let index = 0; index < input.length; index += PARSE_CHUNK) {
    parser.tokenizer.write(input.slice(index, index + PARSE_CHUNK), false);
    await budget.checkpoint();
  }
  parser.tokenizer.write("", true);
  return parser.document;
}
