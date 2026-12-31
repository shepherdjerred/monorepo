import type { MouseEventHandler, ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

export type SentenceRowProps = {
  /** A `ChampionFace`, `PersonInitial` or `RowIcon`. */
  leading?: ReactNode;
  /** The sentence. `<b>` marks the emphasised parts. */
  sentence: ReactNode;
  /** A quieter second line. */
  detail?: ReactNode;
  /**
   * A value or an action on the right. Stays clickable over a linked row; give
   * it `data-focus-ring-container` there, because the row's ring is the link's.
   */
  trailing?: ReactNode;
  /** Makes the whole row a link; the sentence is its name. */
  href?: string;
  /** For a link a router takes over. Needs `href`. */
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  /** Makes the whole row a button instead; the sentence is its name. */
  onPress?: () => void;
  /** For a row with `onPress`. */
  disabled?: boolean;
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
  onPress,
  disabled = false,
  you = false,
  size = "m",
  className,
}: SentenceRowProps) {
  const linked = href !== undefined || onPress !== undefined;
  return (
    <div
      className={cn("scout-sentence-row", className)}
      data-size={size}
      data-linked={linked ? "true" : undefined}
      data-focus-ring-container={linked ? "" : undefined}
      data-you={you ? "true" : undefined}
    >
      {leading === undefined ? null : (
        <span className="scout-sentence-row__leading">{leading}</span>
      )}
      <span className="scout-sentence-row__text">
        <span className="scout-sentence-row__sentence">
          <Target
            href={href}
            onClick={onClick}
            onPress={onPress}
            disabled={disabled}
          >
            {sentence}
          </Target>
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

/** What a press on the row reaches: a link, a button, or nothing. */
function Target({
  href,
  onClick,
  onPress,
  disabled,
  children,
}: {
  href: string | undefined;
  onClick: SentenceRowProps["onClick"] | undefined;
  onPress: (() => void) | undefined;
  disabled: boolean;
  children: ReactNode;
}) {
  if (href !== undefined) {
    return (
      <a className="scout-sentence-row__link" href={href} onClick={onClick}>
        {children}
      </a>
    );
  }
  if (onPress === undefined) return children;
  return (
    <button
      type="button"
      className="scout-sentence-row__link"
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  );
}
