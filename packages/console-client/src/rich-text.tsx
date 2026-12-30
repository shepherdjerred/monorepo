import type { ReactNode } from "react";
import {
  entityRefPage,
  findEntityRefs,
  type EntityRefMatch,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { EntityChip, type ConsoleAppId } from "./entity-chip.tsx";

export type RichTextProps = {
  /** Plain text that may contain inline entity references (`AI-123`, `INC-45`, `PR #12`). */
  readonly text: string;
  /** Current console app id, passed to `EntityChip` for in-app navigation. */
  readonly currentApp?: ConsoleAppId;
  /** Also recognize first-party app and PR URLs. @default false */
  readonly urls?: boolean;
  /**
   * Link refs whose destination page does not show the individual item
   * (e.g. `MB-1050` -> `/merge`). @default false
   */
  readonly linkAll?: boolean;
  /** Wrapper element tag. @default "span" */
  readonly as?: "span" | "p" | "div";
  readonly className?: string;
  /** Optional custom renderer for each matched reference. */
  readonly renderRef?: (match: EntityRefMatch, rawText: string) => ReactNode;
};

function buildRichTextNodes(
  text: string,
  matches: readonly EntityRefMatch[],
  options: {
    readonly currentApp?: ConsoleAppId | undefined;
    readonly linkAll: boolean;
    readonly renderRef?:
      | ((match: EntityRefMatch, rawText: string) => ReactNode)
      | undefined;
  },
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (const match of matches) {
    if (!options.linkAll && !entityRefPage(match.ref).showsItem) {
      continue;
    }
    if (match.start > cursor) {
      nodes.push(text.slice(cursor, match.start));
    }
    const raw = text.slice(match.start, match.end);
    const key = `${String(match.start)}:${match.ref.id}`;
    nodes.push(
      options.renderRef === undefined ? (
        <EntityChip
          key={key}
          refId={match.ref}
          label={raw}
          {...(options.currentApp === undefined
            ? {}
            : { currentApp: options.currentApp })}
        />
      ) : (
        <span key={key}>{options.renderRef(match, raw)}</span>
      ),
    );
    cursor = match.end;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

/**
 * Renders plain text with inline entity references parsed via
 * `@shepherdjerred/ops-model/entity-refs.ts` into `EntityChip` links without
 * using `dangerouslySetInnerHTML`.
 */
export function RichText({
  text,
  currentApp,
  urls = false,
  linkAll = false,
  as = "span",
  className,
  renderRef,
}: RichTextProps): React.JSX.Element {
  const Wrapper = as;
  const matches = findEntityRefs(text, { urls });
  const content =
    matches.length === 0
      ? text
      : buildRichTextNodes(text, matches, { currentApp, linkAll, renderRef });

  return (
    <Wrapper {...(className === undefined ? {} : { className })}>
      {content}
    </Wrapper>
  );
}
