/**
 * Small layout pieces "Your competitions" and "Your reports" share. The row and
 * the page heading should become the design system's sentence row and page
 * title once those land.
 */
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import type { ReactNode } from "react";
import { Link } from "react-router";

/** A disc, a title, one line of facts and an "Open" link. */
export function MineRow(props: {
  disc: ReactNode;
  title: string;
  detail: string;
  to: string;
  /** A short label beside the title, such as "Invited". */
  note?: ReactNode;
}) {
  return (
    <li className="flex items-center gap-4">
      <span
        aria-hidden="true"
        className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--scout-surface-inset-strong)] text-scout-brand"
      >
        {props.disc}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2">
          <b className="font-display text-xl leading-snug [overflow-wrap:anywhere]">
            {props.title}
          </b>
          {props.note}
        </span>
        <span className="block text-scout-subtle">{props.detail}</span>
      </span>
      <Link
        to={props.to}
        aria-label={`Open ${props.title}`}
        className={chipVariants({ variant: "ghost" })}
      >
        Open
      </Link>
    </li>
  );
}

export function MineRows(props: { children: ReactNode }) {
  return <ul className="m-0 grid list-none gap-4 p-0">{props.children}</ul>;
}

/** Some servers were left out because Discord could not answer for them. */
export function PartialNotice(props: { onRetry: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3">
      <p className="m-0 font-semibold">Some servers couldn’t be checked.</p>
      <Chip onClick={props.onRetry}>Retry</Chip>
    </div>
  );
}

export function MineEmpty(props: {
  title: string;
  lead: string;
  action: ReactNode;
}) {
  return (
    <PageState
      kind="empty"
      level={1}
      id="mine-empty"
      title={props.title}
      lead={props.lead}
      actions={props.action}
    />
  );
}

export function MoreButton(props: {
  label: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <Chip
      variant="ghost"
      className="justify-self-start"
      disabled={props.busy}
      onClick={props.onClick}
    >
      {props.busy ? "Loading…" : props.label}
    </Chip>
  );
}
