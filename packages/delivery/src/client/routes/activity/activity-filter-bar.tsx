import { FilterBar } from "@shepherdjerred/console-ui";
import {
  ACTOR_MAX,
  ENTITY_MAX,
  PROBLEM_CHOICES,
  WITHIN_CHOICES,
} from "#client/routes/list-filters.ts";
import {
  FILTER_SEARCH_ID,
  FilterInput,
  FilterSelect,
  isFiltered,
} from "#client/routes/list-page.tsx";

type ActivitySearch = {
  cursor?: string | undefined;
  action?: string | undefined;
  actor?: string | undefined;
  entity?: string | undefined;
  problems?: string | undefined;
  within?: string | undefined;
};

type ActivityPatch = Omit<ActivitySearch, "cursor">;

/** Instant filter toolbar for the Activity audit trail. */
export function ActivityFilterBar({
  search,
  onCommit,
  onClear,
}: {
  search: ActivitySearch;
  onCommit: (next: ActivityPatch) => void;
  onClear: () => void;
}) {
  const update = (patch: ActivityPatch) => {
    onCommit({
      action: patch.action ?? search.action,
      actor: patch.actor ?? search.actor,
      entity: patch.entity ?? search.entity,
      problems: patch.problems ?? search.problems,
      within: patch.within ?? search.within,
    });
  };
  return (
    <search aria-label="Filter activity">
      <FilterBar
        search={{
          id: FILTER_SEARCH_ID,
          value: search.action ?? "",
          onChange: (action) => {
            update({ action });
          },
          label: "Action prefix",
          placeholder: "deployment. (/)",
        }}
        filters={
          <>
            <FilterSelect
              label="Show"
              name="problems"
              value={search.problems ?? ""}
              onChange={(event) => {
                update({ problems: event.currentTarget.value });
              }}
            >
              <option value="">Everything</option>
              {PROBLEM_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </FilterSelect>
            <FilterSelect
              label="Time range"
              name="within"
              value={search.within ?? ""}
              onChange={(event) => {
                update({ within: event.currentTarget.value });
              }}
            >
              {WITHIN_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
              <option value="">Any time</option>
            </FilterSelect>
            <FilterInput
              label="Actor"
              name="actor"
              maxLength={ACTOR_MAX}
              value={search.actor ?? ""}
              onChange={(event) => {
                update({ actor: event.currentTarget.value });
              }}
            />
            <FilterInput
              label="Entity"
              name="entity"
              maxLength={ENTITY_MAX}
              value={search.entity ?? ""}
              onChange={(event) => {
                update({ entity: event.currentTarget.value });
              }}
            />
          </>
        }
        active={isFiltered(search)}
        onClear={onClear}
      />
    </search>
  );
}
