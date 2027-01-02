import * as css from "css-select";
import type { AnyNode, Document, Element } from "domhandler";
import { DomUtils } from "htmlparser2";

// css-select supports custom DOM adapters. Its default adapter searches any
// htmlparser2 node (including the document) but only returns elements.
export const selectAll = css.selectAll<AnyNode, Element>;
export const selectOne = css.selectOne<AnyNode, Element>;

/** Provider fragments can omit the body element. */
export function bodyText(doc: Document): string {
  return DomUtils.textContent(selectOne("body", doc) ?? doc);
}
