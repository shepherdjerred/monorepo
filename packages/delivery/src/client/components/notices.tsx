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
 * Page news as console-ui's full-bleed `Banner`: glyph, word and a sentence
 * or two. An `id` names the text for `aria-describedby`, and `role` makes the
 * text, not the glyph's word, the live region; `name` marks the notice for
 * tests and scripts that look for one kind of news.
 */
export function Notice({
  tone = "warning",
  role,
  id,
  name,
  focusOnMount,
  actions,
  children,
}: {
  tone?: NoticeTone;
  role?: "status" | "alert";
  id?: string;
  name?: string;
  /** Takes focus as it mounts, for news that replaces the control that was focused. */
  focusOnMount?: (node: HTMLElement | null) => void;
  /** A button or link at the end of the row that resolves it, such as Try again. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const banner = (
    <Banner
      severity={SEVERITY[tone]}
      {...(actions === undefined ? {} : { actions })}
    >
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
  );
  return name === undefined ? banner : <div data-notice={name}>{banner}</div>;
}

export function ErrorNotice({ error }: { error: unknown }) {
  return (
    <Notice tone="error" role="alert">
      {errorMessage(error)}
    </Notice>
  );
}
