import type { HTMLAttributes, ReactNode } from "react";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { ArtBackdrop } from "#src/art/stage.tsx";
import { cn } from "#src/lib/cn.ts";
import { HeroArtImage, type ArtSide, type HeroArt } from "./hero-art.tsx";

export type HeroPanelProps = Omit<HTMLAttributes<HTMLElement>, "children"> & {
  /** The words: a heading and whatever sits under it. */
  children: ReactNode;
  /** A champion fading in behind the far side. Omit for a plain hero. */
  art?: HeroArt;
  /**
   * Instead of `art`: a scene or an `ArtFigure` from the art kit, drawn behind
   * the whole panel and faded out under the words. In a narrow panel it becomes
   * a band above them. It is hidden from assistive technology, so it must carry
   * no fact of its own. For centred words, use `ArtStage`.
   */
  artSlot?: ReactNode;
  /** Which side the words sit on; the art takes the other. */
  align?: ArtSide;
  /** A control that floats over the art side, such as a search chip. */
  action?: ReactNode;
};

/**
 * The lead panel of a page: words on one side, a champion's splash art fading
 * in from the other. Without `art` it is a plain panel of words. Render it as
 * a landmark by giving it `aria-labelledby` and the heading's id.
 */
export function HeroPanel({
  children,
  art,
  artSlot,
  align = "start",
  action,
  className,
  ...props
}: HeroPanelProps) {
  if (art !== undefined && artSlot !== undefined) {
    throw new Error("HeroPanel takes `art` or `artSlot`, not both");
  }
  const artSide: ArtSide = align === "end" ? "start" : "end";
  return (
    <Panel variant="hero" asChild>
      <section
        {...props}
        className={cn("scout-hero-panel", className)}
        data-align={align}
        data-art={
          artSlot === undefined
            ? art === undefined
              ? "none"
              : "splash"
            : "slot"
        }
      >
        {art === undefined ? null : <HeroArtImage art={art} side={artSide} />}
        {artSlot === undefined ? null : (
          <div aria-hidden="true">
            <ArtBackdrop clear={align}>{artSlot}</ArtBackdrop>
          </div>
        )}
        <div className="scout-hero-panel__text">{children}</div>
        {action === undefined ? null : (
          <div className="scout-hero-panel__action" data-side={artSide}>
            {action}
          </div>
        )}
      </section>
    </Panel>
  );
}
