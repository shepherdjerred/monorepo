import { Fragment, createContext, useContext, type ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";
import {
  GameFactTooltip,
  type EntityTooltipExtras,
} from "#src/domain/tooltips/entity-tooltip.tsx";
import { pieceTipText } from "#src/domain/tips/tip-text-segments.ts";
import type { GameFactKind } from "@scout-for-lol/data/game-facts/schema.ts";
import { gameFactAttributes } from "@scout-for-lol/data/game-facts/trigger.ts";
import type { TextRef } from "@scout-for-lol/data/tips/output/champion-tips.ts";

/**
 * What the page adds to the tooltip a reference opens: its own Scout block,
 * the link out, and the same for the parts inside. `defaultOpen` and
 * `presentation` show one in place, as the stories do.
 */
export type TipTooltipOptions = EntityTooltipExtras & {
  defaultOpen?: boolean | undefined;
  presentation?: "auto" | "popover" | "sheet" | undefined;
};

/**
 * Called with the entity a reference names; return nothing for the plain game
 * tooltip.
 */
export type TipTooltipExtras = (
  kind: GameFactKind,
  key: string,
) => TipTooltipOptions | undefined;

const DelegatedTipsContext = createContext(false);

/**
 * Renders the tips inside it for a page that mounts
 * `DelegatedGameFactTooltips`: each reference is an element marked with
 * `data-game-fact`, so the page's one script opens its tooltip and the tips
 * need no provider, no script of their own and no client render. Without the
 * script nothing opens and nothing is missing.
 */
export function DelegatedTipTooltips(props: { children: ReactNode }) {
  return (
    <DelegatedTipsContext.Provider value={true}>
      {props.children}
    </DelegatedTipsContext.Provider>
  );
}

export type TipTextProps = {
  text: string;
  /** The spans of `text` that name a game entity, as generated. */
  refs: readonly TextRef[];
  tooltipExtras?: TipTooltipExtras | undefined;
  className?: string | undefined;
};

/**
 * One generated sentence with each referenced entity's first mention as a
 * rich-tooltip trigger: "Charm" opens the ability, "stunned" opens the
 * keyword. Later mentions of the same entity in the text are plain text. A
 * reference sits inside a sentence, which WCAG 2.5.8 exempts from the 24px
 * target size, so the design audit's small-target check skips it. Must sit
 * inside a `GameFactProvider`, unless it sits inside `DelegatedTipTooltips`,
 * where it needs neither. A span that does not fit the text throws; see
 * `splitTipText`.
 */
export function TipText(props: TipTextProps) {
  const { text, refs, tooltipExtras, className } = props;
  const delegated = useContext(DelegatedTipsContext);
  return (
    <span className={cn("scout-tip-text", className)}>
      {pieceTipText(text, refs).map((segment) => {
        if (segment.type === "text" || segment.repeat) {
          return <Fragment key={segment.start}>{segment.text}</Fragment>;
        }
        const reference = delegated ? (
          <span
            className="scout-tip-text__ref"
            data-design-audit-allow-small-target=""
            {...gameFactAttributes({
              kind: segment.ref.kind,
              key: segment.ref.key,
              name: segment.text,
            })}
          >
            {segment.text}
          </span>
        ) : (
          <GameFactTooltip
            kind={segment.ref.kind}
            factKey={segment.ref.key}
            label={segment.text}
            {...tooltipExtras?.(segment.ref.kind, segment.ref.key)}
          >
            <button
              type="button"
              className="scout-tip-text__ref"
              data-design-audit-allow-small-target=""
            >
              {segment.text}
            </button>
          </GameFactTooltip>
        );
        return segment.trailing === "" ? (
          <Fragment key={segment.start}>{reference}</Fragment>
        ) : (
          <span key={segment.start} className="scout-tip-text__unit">
            {reference}
            {segment.trailing}
          </span>
        );
      })}
    </span>
  );
}
