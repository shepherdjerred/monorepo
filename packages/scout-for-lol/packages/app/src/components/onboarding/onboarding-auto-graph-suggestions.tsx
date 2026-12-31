import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Checkbox } from "@scout-for-lol/design-system/components/forms/checkbox";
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

/**
 * The teammates the scan found, each addable on its own or ticked and added
 * together.
 */
export function AutoGraphSuggestionsCard(props: {
  suggestions: readonly GraphSuggestion[];
  selectedPuuids: ReadonlySet<string>;
  addingPuuids: ReadonlySet<string>;
  isBusy: boolean;
  onToggleSelected: (puuid: string, checked: boolean) => void;
  onAddSuggestions: (targets: readonly GraphSuggestion[]) => void;
}) {
  if (props.suggestions.length === 0) return null;

  const selectedSuggestions = props.suggestions.filter((item) =>
    props.selectedPuuids.has(item.puuid),
  );

  return (
    <Panel className="grid gap-3 p-3 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 px-2">
        <h2 className={SECTION_HEADING}>
          You play with {props.suggestions.length.toString()}
        </h2>
        {selectedSuggestions.length > 0 && (
          <button
            type="button"
            className={chipVariants({ variant: "go" })}
            disabled={props.isBusy}
            onClick={() => {
              props.onAddSuggestions(selectedSuggestions);
            }}
          >
            Add selected ({selectedSuggestions.length.toString()})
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
              <span className="flex items-center gap-3">
                <Checkbox
                  aria-label={`Select ${suggestion.riotId}`}
                  checked={props.selectedPuuids.has(suggestion.puuid)}
                  disabled={props.isBusy}
                  onCheckedChange={(checked) => {
                    props.onToggleSelected(suggestion.puuid, checked === true);
                  }}
                />
                <button
                  type="button"
                  className={chipVariants({ variant: "default" })}
                  aria-label={`Add ${suggestion.riotId}`}
                  disabled={props.isBusy}
                  onClick={() => {
                    props.onAddSuggestions([suggestion]);
                  }}
                >
                  {props.addingPuuids.has(suggestion.puuid) ? "Adding…" : "Add"}
                </button>
              </span>
            }
          />
        ))}
      </RowList>
    </Panel>
  );
}
