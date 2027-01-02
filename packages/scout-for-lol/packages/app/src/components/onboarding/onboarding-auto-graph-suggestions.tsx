import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { regionLabel } from "#src/lib/regions.ts";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import type { GraphSuggestion } from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";

function detail(suggestion: GraphSuggestion): string {
  return [
    `#${suggestion.tagLine}`,
    suggestion.gamesTogether === 1
      ? "1 game together"
      : `${suggestion.gamesTogether.toString()} games together`,
    regionLabel(suggestion.region),
    ...(suggestion.sharedWithCount >= 2
      ? [`Plays with ${suggestion.sharedWithCount.toString()} tracked players`]
      : []),
  ].join(" · ");
}

/** The teammates the scan found, each addable on its own or all at once. */
export function AutoGraphSuggestionsCard(props: {
  suggestions: readonly GraphSuggestion[];
  addingPuuids: ReadonlySet<string>;
  isBusy: boolean;
  onAddSuggestions: (targets: readonly GraphSuggestion[]) => void;
}) {
  const count = props.suggestions.length;
  if (count === 0) return null;

  return (
    <Panel className="grid gap-3 p-3 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 px-2">
        <h2 className={SECTION_HEADING}>You play with {count.toString()}</h2>
        {count > 1 && (
          <button
            type="button"
            className={chipVariants({ variant: "go" })}
            disabled={props.isBusy}
            onClick={() => {
              props.onAddSuggestions(props.suggestions);
            }}
          >
            Add all
          </button>
        )}
      </div>
      <RowList aria-label="Teammates">
        {props.suggestions.map((suggestion) => (
          <SentenceRow
            key={suggestion.puuid}
            leading={<PersonInitial name={suggestion.gameName} />}
            sentence={<b>{suggestion.gameName}</b>}
            detail={detail(suggestion)}
            trailing={
              <button
                type="button"
                className={chipVariants({
                  variant: count === 1 ? "go" : "default",
                })}
                aria-label={`Add ${suggestion.riotId}`}
                disabled={props.isBusy}
                onClick={() => {
                  props.onAddSuggestions([suggestion]);
                }}
              >
                {props.addingPuuids.has(suggestion.puuid) ? "Adding…" : "Add"}
              </button>
            }
          />
        ))}
      </RowList>
    </Panel>
  );
}
