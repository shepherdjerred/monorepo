import { useId, type ReactNode } from "react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { OverviewPlayer } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";

export function Head({ player }: { readonly player: OverviewPlayer }) {
  return <PlayerAvatar seed={player.uuid} skinHash={player.skinHash} />;
}

export function Name({ player }: { readonly player: OverviewPlayer }) {
  return (
    <SiteLink href={`/player/${player.uuid}`}>
      <b>{player.name}</b>
    </SiteLink>
  );
}

/** One column of a panel split in three, with its own title and link. */
export function Column({
  title,
  href,
  linkLabel,
  children,
}: {
  readonly title: string;
  readonly href: string;
  readonly linkLabel: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="overviewColumn" aria-labelledby={id}>
      <div className="overviewColumnTitle">
        <h2 id={id}>{title}</h2>
        <SiteLink href={href} aria-label={`${linkLabel}: ${title}`}>
          {linkLabel}
        </SiteLink>
      </div>
      {children}
    </section>
  );
}

/** A picture or head, two lines of text, and something at the end. */
export function Row({
  lead,
  title,
  detail,
  end,
}: {
  readonly lead?: ReactNode;
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly end?: ReactNode;
}) {
  return (
    <li className="overviewRow">
      {lead}
      <span className="overviewRowText">
        <span>{title}</span>
        {detail === undefined ? null : (
          <span className="stormMuted">{detail}</span>
        )}
      </span>
      {end === undefined ? null : <span className="overviewRowEnd">{end}</span>}
    </li>
  );
}
