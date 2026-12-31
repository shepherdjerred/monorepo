import type { MouseEventHandler, ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type PageTitleBack = {
  /** The section the page belongs to: "Competitions", a server's name. */
  label: string;
  href: string;
  /** For a link a router takes over. */
  onClick?: MouseEventHandler<HTMLAnchorElement>;
};

export type PageTitleProps = {
  title: ReactNode;
  /** One plain fact or two: "9 players. Every game." Never explains the page. */
  facts?: ReactNode;
  back?: PageTitleBack;
  /** Buttons or chips. They sit on the right and wrap below on a phone. */
  actions?: ReactNode;
  /** "center" stacks and centres everything, for a page with nothing beside it. */
  align?: "start" | "center";
  /** The heading's id, for `aria-labelledby`. */
  id?: string;
  className?: string;
};

/** The top of a page: where it is, its name, a fact and what can be done. */
export function PageTitle({
  title,
  facts,
  back,
  actions,
  align = "start",
  id,
  className,
}: PageTitleProps) {
  return (
    <header className={cn("scout-page-title", className)} data-align={align}>
      <div className="scout-page-title__row">
        <div className="scout-page-title__text">
          {back === undefined ? null : (
            <a
              className="scout-page-title__back"
              href={back.href}
              onClick={back.onClick}
            >
              {back.label}
            </a>
          )}
          <h1 className="scout-page-title__heading" id={id}>
            {title}
          </h1>
          {facts === undefined ? null : (
            <p className="scout-page-title__facts">{facts}</p>
          )}
        </div>
        {actions === undefined ? null : (
          <div className="scout-page-title__actions">{actions}</div>
        )}
      </div>
    </header>
  );
}
