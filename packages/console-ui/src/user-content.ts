/**
 * Marks a region that renders content the console does not own: an artifact's
 * Markdown, an email body, a customer's page in a frame. The console's own
 * rules (one `h1` in the header bar, table sizes, type scale) do not judge
 * what is inside it, so the browser audit skips it.
 *
 * Put it on the region, not on the page: `<article {...USER_CONTENT} />`.
 */
export const USER_CONTENT_ATTRIBUTE = "data-user-content";

/** Spread onto a region that renders user content. */
export const USER_CONTENT = { [USER_CONTENT_ATTRIBUTE]: "" } as const;
