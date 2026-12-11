/**
 * The page types a console page can declare on its root element. A page with
 * no marker is a normal page: `ConsoleShell` with a `HeaderBar`.
 *
 * `workspace` is the exception for a page that is a canvas or an editor and
 * needs the whole viewport (Artifacts' board and focused artifact). It has no
 * sidebar and no header bar; exactly one 15px `h1` (a floating title) still
 * names the page, and everything else is built from shared tokens and pieces.
 * The browser audit checks the one `h1` and the usual rules, not the frame.
 */
export const PAGE_TYPE_ATTRIBUTE = "data-page-type";

export type PageType = "workspace";

/** Spread onto the page root: `<main {...pageType("workspace")} />`. */
export function pageType(type: PageType): {
  readonly "data-page-type": PageType;
} {
  return { [PAGE_TYPE_ATTRIBUTE]: type } as const;
}
