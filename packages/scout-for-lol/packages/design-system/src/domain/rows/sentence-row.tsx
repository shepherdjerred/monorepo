import type { MouseEventHandler, ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type SentenceRowProps = {
  /** A `ChampionFace`, `PersonInitial` or `RowIcon`. */
  leading?: ReactNode;
  /** The sentence. `<b>` marks the emphasised parts. */
  sentence: ReactNode;
  /** A quieter second line. */
  detail?: ReactNode;
  /** A value or an action on the right. Stays clickable over a linked row. */
  trailing?: ReactNode;
  /** Makes the whole row a link; the sentence is its name. */
  href?: string;
  /** For a link a router takes over. Needs `href`. */
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  /** The viewer's own row. */
  you?: boolean;
  /** "s" for a dense feed. */
  size?: "m" | "s";
  className?: string;
};

/** One thing, said as a sentence, with who or what it is about in front. */
export function SentenceRow({
  leading,
  sentence,
  detail,
  trailing,
  href,
  onClick,
  you = false,
  size = "m",
  className,
}: SentenceRowProps) {
  return (
    <div
      className={cn("scout-sentence-row", className)}
      data-size={size}
      data-linked={href === undefined ? undefined : "true"}
      data-you={you ? "true" : undefined}
    >
      {leading === undefined ? null : (
        <span className="scout-sentence-row__leading">{leading}</span>
      )}
      <span className="scout-sentence-row__text">
        <span className="scout-sentence-row__sentence">
          {href === undefined ? (
            sentence
          ) : (
            <a
              className="scout-sentence-row__link"
              href={href}
              onClick={onClick}
            >
              {sentence}
            </a>
          )}
        </span>
        {detail === undefined ? null : (
          <span className="scout-sentence-row__detail">{detail}</span>
        )}
      </span>
      {trailing === undefined ? null : (
        <span className="scout-sentence-row__trailing">{trailing}</span>
      )}
    </div>
  );
}
