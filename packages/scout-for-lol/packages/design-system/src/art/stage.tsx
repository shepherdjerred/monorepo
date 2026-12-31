import type { HTMLAttributes, ReactNode } from "react";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { cn } from "#src/lib/cn.ts";

/** The side the words are on, which the art leaves clear. */
export type ArtClear = "start" | "end" | "none";

/**
 * Art behind a panel's words. It fills the nearest positioned ancestor, fades
 * out under the words, and never takes a click. The words are taken to be
 * `--scout-art-words` wide (46%); a panel with wider words sets that on itself.
 * In a narrow panel it becomes a band along the top, `--scout-art-band` tall,
 * that fades into the words.
 */
export function ArtBackdrop({
  clear = "start",
  className,
  children,
}: {
  clear?: ArtClear;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("scout-art-backdrop", className)} data-clear={clear}>
      <div className="scout-art-backdrop__view">{children}</div>
    </div>
  );
}

/** Puts one ring or star on the far side of a backdrop, whole and unfaded. */
export function ArtFigure({ children }: { children: ReactNode }) {
  return <div className="scout-art-figure">{children}</div>;
}

export type ArtStageProps = HTMLAttributes<HTMLElement> & {
  /** A scene, or an `ArtFigure`. */
  art: ReactNode;
  /** Where the words sit. `centre` is for a moment with nothing beside it. */
  align?: "start" | "end" | "centre";
};

/**
 * A panel with words over art. Give it `aria-labelledby` to make it a landmark.
 */
export function ArtStage({
  art,
  align = "start",
  className,
  children,
  ...props
}: ArtStageProps) {
  return (
    <Panel variant="hero" asChild>
      <section
        {...props}
        className={cn("scout-art-stage", className)}
        data-align={align}
      >
        <ArtBackdrop clear={align === "centre" ? "none" : align}>
          {art}
        </ArtBackdrop>
        <div className="scout-art-stage__words">{children}</div>
      </section>
    </Panel>
  );
}
