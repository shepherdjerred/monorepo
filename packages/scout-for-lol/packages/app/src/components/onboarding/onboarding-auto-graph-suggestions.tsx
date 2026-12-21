import { Badge } from "@scout-for-lol/design-system/components/badge";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  Card,
  CardContent,
} from "@scout-for-lol/design-system/components/card";
import { Checkbox } from "@scout-for-lol/design-system/components/forms/checkbox";
import { regionLabel } from "#src/lib/regions.ts";
import type { GraphSuggestion } from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";

/**
 * Discovered teammates list for Automatic Setup, supporting 1-click add,
 * multi-select batch add, and mutual-friend badges.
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
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">
              Discovered teammates ({props.suggestions.length.toString()})
            </p>
            <p className="text-xs text-scout-subtle">
              Adding friends automatically scans their games to surface mutual
              teammates.
            </p>
          </div>
          {selectedSuggestions.length > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={props.isBusy}
              onClick={() => {
                props.onAddSuggestions(selectedSuggestions);
              }}
            >
              Add selected ({selectedSuggestions.length.toString()})
            </Button>
          )}
        </div>

        <ul className="space-y-2">
          {props.suggestions.map((suggestion) => {
            const isChecked = props.selectedPuuids.has(suggestion.puuid);
            const isRowAdding = props.addingPuuids.has(suggestion.puuid);
            return (
              <li
                key={suggestion.puuid}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <Checkbox
                  aria-label={`Select ${suggestion.riotId}`}
                  checked={isChecked}
                  disabled={props.isBusy}
                  onCheckedChange={(checked) => {
                    props.onToggleSelected(suggestion.puuid, checked === true);
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate font-medium">
                      {suggestion.riotId}
                    </span>
                    <Badge variant="secondary">
                      {regionLabel(suggestion.region)}
                    </Badge>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-scout-subtle">
                    <span>
                      {suggestion.gamesTogether === 1
                        ? "1 game together"
                        : `${suggestion.gamesTogether.toString()} games together`}
                    </span>
                    {suggestion.sharedWithCount >= 2 && (
                      <Badge variant="default">
                        Plays with {suggestion.sharedWithCount.toString()}{" "}
                        tracked friends
                      </Badge>
                    )}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={props.isBusy}
                  onClick={() => {
                    props.onAddSuggestions([suggestion]);
                  }}
                >
                  {isRowAdding ? "Adding…" : "Add"}
                </Button>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
