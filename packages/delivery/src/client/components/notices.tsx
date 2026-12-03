import type { ReactNode } from "react";
import { Banner, type Severity } from "@shepherdjerred/console-ui";

/**
 * An error in the words a person reads. A Delivery API error is its message
 * alone: the code (`CONFLICT`, `INVALID`) is for programs, not for people.
 */
export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** How a notice reads: what it asks of the reader, not how loud it is. */
export type NoticeTone = "warning" | "info" | "error" | "success";

const SEVERITY: Readonly<Record<NoticeTone, Severity>> = {
  warning: "warning",
  info: "info",
  error: "error",
  success: "ok",
};

/**
 * Where a notice sits, so its full-bleed row lines up with its surroundings:
 * `page` runs edge to edge across the padded page, `panel` across a panel's
 * padding, and `inline` stays inside whatever holds it.
 */
export type NoticeBleed = "page" | "panel" | "inline";

/**
 * Page news as console-ui's `Banner`: glyph, word and a sentence or two. An
 * `id` names the text for `aria-describedby`, and `role` makes the text, not
 * the glyph's word, the live region; `name` marks the notice for tests and
 * scripts that look for one kind of news.
 */
export function Notice({
  tone = "warning",
  bleed = "panel",
  role,
  id,
  name,
  focusOnMount,
  children,
}: {
  tone?: NoticeTone;
  bleed?: NoticeBleed;
  role?: "status" | "alert";
  id?: string;
  name?: string;
  /** Takes focus as it mounts, for news that replaces the control that was focused. */
  focusOnMount?: (node: HTMLElement | null) => void;
  children: ReactNode;
}) {
  return (
    <div
      className={bleed === "inline" ? undefined : `bleed-${bleed}`}
      data-notice={name}
    >
      <Banner severity={SEVERITY[tone]}>
        <div
          id={id}
          role={role}
          {...(focusOnMount === undefined
            ? {}
            : { tabIndex: -1, ref: focusOnMount })}
        >
          {children}
        </div>
      </Banner>
    </div>
  );
}

export function ErrorNotice({
  error,
  bleed,
}: {
  error: unknown;
  bleed?: NoticeBleed;
}) {
  return (
    <Notice
      tone="error"
      role="alert"
      {...(bleed === undefined ? {} : { bleed })}
    >
      {errorMessage(error)}
    </Notice>
  );
}
