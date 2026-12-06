import { useState } from "react";
import {
  asRow,
  createdQuery,
  filterRow,
  rowGroups,
  type Row,
} from "@shepherdjerred/console-ui/components/pickers/combobox-list.tsx";
import {
  flattenOptions,
  type PickerOption,
  type PickerOptions,
} from "@shepherdjerred/console-ui/components/pickers/options.tsx";
import {
  useAsyncResults,
  type AsyncLoad,
  type AsyncResults,
} from "@shepherdjerred/console-ui/components/pickers/use-async-results.ts";

/** What every combobox takes about its options. */
export type ComboboxSourceProps = {
  /** The accessible name of the control and its list. */
  readonly label: string;
  /**
   * The options, or the ones known before any search (keep the selected
   * ones here). A function of the typed text lists exactly what it returns:
   * the app filters, orders and folds.
   */
  readonly options?: PickerOptions | ((query: string) => PickerOptions);
  /**
   * Loads options for what is typed (also `""` on opening). Debounced, and
   * aborted when a newer query wins; "Searching…" shows meanwhile.
   */
  readonly loadOptions?: AsyncLoad<PickerOptions>;
  /** The wait before `loadOptions` runs, in ms (200). */
  readonly debounceMs?: number;
  readonly placeholder?: string;
  /** Shown when nothing matches ("No matches"). */
  readonly emptyText?: string;
  /**
   * Offers a "Create …" row when what is typed matches no option. Return
   * the new option to select it.
   */
  readonly onCreate?: (
    query: string,
  ) => PickerOption | undefined | Promise<PickerOption | undefined>;
  /** The create row's text ("Create “…”"). */
  readonly createLabel?: (query: string) => string;
  readonly id?: string;
  readonly disabled?: boolean;
};

type QueryOptions = (query: string) => PickerOptions;

/** Fixed options, or a function of the typed text the app filters with. */
function splitOptions(options: ComboboxSourceProps["options"]): {
  readonly fixed: PickerOptions;
  readonly byQuery: QueryOptions | undefined;
} {
  return typeof options === "function"
    ? { fixed: [], byQuery: options }
    : { fixed: options ?? [], byQuery: undefined };
}

/** What the list shows: loaded results, the app's filtered options, or the fixed ones. */
function sourceOptions(
  load: AsyncLoad<PickerOptions> | undefined,
  fixed: PickerOptions,
  byQuery: QueryOptions | undefined,
  search: { query: string; results: AsyncResults<PickerOptions> },
): PickerOptions {
  if (load !== undefined) {
    return search.results.status === "done" ? search.results.value : [];
  }
  return byQuery === undefined ? fixed : byQuery(search.query);
}

function statusText(
  props: ComboboxSourceProps,
  results: AsyncResults<PickerOptions>,
): string | null {
  if (props.loadOptions === undefined || results.status === "idle") {
    return null;
  }
  if (results.status === "loading") return "Searching…";
  return results.status === "error" ? "Search failed. Try again." : null;
}

/** The state every combobox shares: the query, async results and remembered picks. */
export function useComboboxState(props: ComboboxSourceProps) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<readonly PickerOption[]>([]);
  const { results, request, cancel } = useAsyncResults(
    props.loadOptions,
    props.debounceMs ?? 200,
  );
  const { fixed, byQuery } = splitOptions(props.options);
  const source = sourceOptions(props.loadOptions, fixed, byQuery, {
    query,
    results,
  });
  const groups = rowGroups(source, query, {
    onCreate: props.onCreate,
    createLabel: props.createLabel,
  });
  const known = [
    ...picked,
    ...flattenOptions(fixed),
    ...groups.flatMap((group) => group.items),
  ];
  const findOption = (value: string): Row =>
    asRow(
      known.find((option) => option.value === value) ?? {
        value,
        label: value,
      },
    );
  const remember = (option: PickerOption): void => {
    setPicked((before) => [
      ...before.filter((earlier) => earlier.value !== option.value),
      option,
    ]);
  };
  const typed = (next: string): void => {
    setQuery(next);
    if (props.loadOptions !== undefined) request(next);
  };
  const opened = (open: boolean): void => {
    if (open) {
      typed("");
    } else {
      cancel();
    }
  };
  /** Creates the typed option; resolves to it once it exists. */
  const create = async (row: Row): Promise<PickerOption | undefined> => {
    const created = await props.onCreate?.(createdQuery(row));
    if (created !== undefined) remember(created);
    return created;
  };
  const appFilters = props.loadOptions !== undefined || byQuery !== undefined;
  return {
    query,
    groups,
    /** The Base UI root props every mode shares. */
    root: {
      items: groups,
      inputValue: query,
      autoHighlight: true,
      disabled: props.disabled ?? false,
      filter: appFilters ? null : filterRow,
      itemToStringLabel: (row: Row) => row.label,
      isItemEqualToValue: (a: Row, b: Row) => a.value === b.value,
      onInputValueChange: (next: string) => {
        typed(next);
      },
    },
    status: statusText(props, results),
    emptyText:
      props.loadOptions !== undefined && query.trim() === ""
        ? "Type to search"
        : (props.emptyText ?? "No matches"),
    findOption,
    remember,
    typed,
    opened,
    create,
  };
}
