import { useCallback, useRef, type ReactNode } from "react";
import { Select } from "@shepherdjerred/storm-theme/react";
import {
  ACTIVITY_GROUPS,
  PLATFORMS,
  PLAYER_SORT_FIELDS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { DirectoryQuery } from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { GROUP_LABELS } from "./directory-columns.tsx";
import { SORTS } from "./sort-labels.ts";

/** Typing pauses this long before the list is asked for again. */
const TYPING_PAUSE_MS = 250;
/** The site header's "Search players" link ends with this fragment. */
export const SEARCH_INPUT_ID = "players-search-q";

function NameSearch({
  value,
  onSearch,
}: {
  readonly value: string;
  readonly onSearch: (text: string) => void;
}): ReactNode {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Stable, so it runs when the box appears and leaves, not on each render.
  const input = useCallback((element: HTMLInputElement) => {
    if (globalThis.location.hash === `#${SEARCH_INPUT_ID}`) element.focus();
    return () => {
      clearTimeout(timer.current);
    };
  }, []);
  // The box keeps what was typed until the address says otherwise.
  const follow = useCallback(
    (form: HTMLFormElement | null) => {
      const box = form?.elements.namedItem("q");
      if (box instanceof HTMLInputElement && box.value.trim() !== value)
        box.value = value;
    },
    [value],
  );
  return (
    <form
      ref={follow}
      className="playersField"
      action="/players"
      onSubmit={(event) => {
        event.preventDefault();
        clearTimeout(timer.current);
        const box = event.currentTarget.elements.namedItem("q");
        if (box instanceof HTMLInputElement) onSearch(box.value);
      }}
    >
      <label htmlFor={SEARCH_INPUT_ID}>Name</label>
      <input
        ref={input}
        id={SEARCH_INPUT_ID}
        name="q"
        type="search"
        placeholder="Minecraft name"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        defaultValue={value}
        onChange={(event) => {
          const text = event.currentTarget.value;
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            onSearch(text);
          }, TYPING_PAUSE_MS);
        }}
      />
    </form>
  );
}

export function DirectoryFilters({
  query,
  onChange,
}: {
  readonly query: DirectoryQuery;
  /** `replace` keeps a half-typed name out of the browser's history. */
  readonly onChange: (
    change: Partial<DirectoryQuery>,
    replace?: boolean,
  ) => void;
}): ReactNode {
  return (
    <search className="playersFilters" aria-label="Filter players">
      <NameSearch
        value={query.q}
        onSearch={(q) => {
          onChange({ q: q.trim() }, true);
        }}
      />
      <Select
        label="Show"
        value={query.online ? "online" : (query.group ?? "everyone")}
        options={[
          { value: "everyone", label: "Everyone" },
          { value: "online", label: "Online now" },
          ...ACTIVITY_GROUPS.map((group) => ({
            value: group,
            label: GROUP_LABELS[group],
          })),
        ]}
        onChange={(value) => {
          onChange({
            online: value === "online",
            group: ACTIVITY_GROUPS.find((group) => group === value) ?? null,
          });
        }}
      />
      <Select
        label="Plays on"
        value={query.platform ?? "both"}
        options={[
          { value: "both", label: "Java and Bedrock" },
          { value: "java", label: "Java" },
          { value: "bedrock", label: "Bedrock" },
        ]}
        onChange={(value) => {
          onChange({
            platform: PLATFORMS.find((platform) => platform === value) ?? null,
          });
        }}
      />
      <Select
        label="Sort by"
        value={query.sort}
        options={PLAYER_SORT_FIELDS.map((field) => ({
          value: field,
          label: SORTS[field].label,
        }))}
        onChange={(sort) => {
          onChange({ sort, dir: sort === "name" ? "asc" : "desc" });
        }}
      />
      {query.town === "" ? null : (
        <button
          type="button"
          className="statsButton"
          onClick={() => {
            onChange({ town: "" });
          }}
        >
          Town: {query.town} <span aria-hidden="true">×</span>
          <span className="stormVisuallyHidden">, remove</span>
        </button>
      )}
    </search>
  );
}
