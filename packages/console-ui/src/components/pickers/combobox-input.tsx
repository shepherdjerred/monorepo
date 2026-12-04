import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { useState } from "react";
import { leavingPopup } from "@shepherdjerred/console-ui/components/overlays/leaving-popup.tsx";
import {
  asRow,
  ComboboxList,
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
} from "@shepherdjerred/console-ui/components/pickers/use-async-results.ts";

export type ComboboxInputProps = {
  /** The field itself is the combobox; what is typed is its value. */
  readonly freeText: true;
  /** The accessible name of the field and its list. */
  readonly label: string;
  /** What is typed. Choosing a suggestion sets it to that option's value. */
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Loads suggestions for what is typed; debounced and aborted like `Combobox`'s. */
  readonly loadOptions: AsyncLoad<PickerOptions>;
  /** The wait before `loadOptions` runs, in ms (200). */
  readonly debounceMs?: number;
  /** A suggestion was chosen, as opposed to text typed. */
  readonly onPick?: (value: string) => void;
  readonly placeholder?: string;
  /** Shown when nothing matches ("No matches"). */
  readonly emptyText?: string;
  /** Shown before anything is typed ("Type to search"). */
  readonly promptText?: string;
  readonly id?: string;
  readonly disabled?: boolean;
  /** For a field opened on request ("Add existing…"). */
  readonly autoFocus?: boolean;
};

const noCreate = { onCreate: undefined, createLabel: undefined };

/**
 * A text field that suggests as you type: the field itself is the
 * combobox, and what is typed stays its value, so a value typed in full
 * (an identifier) needs no pick. An option whose value equals the text,
 * ignoring case, counts as chosen.
 */
export function ComboboxInput(props: ComboboxInputProps): React.JSX.Element {
  const { results, request } = useAsyncResults(
    props.loadOptions,
    props.debounceMs ?? 200,
  );
  const [chosen, setChosen] = useState<PickerOption>();
  const text = props.value.trim();
  const loaded = results.status === "done" ? results.value : [];
  const groups = rowGroups(loaded, text, noCreate);
  const matches = (option: PickerOption | undefined): boolean =>
    option?.value.toLowerCase() === text.toLowerCase();
  const exact = [...flattenOptions(loaded), chosen].find((option) =>
    matches(option),
  );
  const status =
    results.status === "loading"
      ? "Searching…"
      : results.status === "error"
        ? "Search failed. Try again."
        : null;
  return (
    <ComboboxPrimitive.Root
      items={groups}
      filter={null}
      value={exact === undefined ? null : asRow(exact)}
      inputValue={props.value}
      autoHighlight
      disabled={props.disabled ?? false}
      itemToStringLabel={(row: Row) => row.value}
      isItemEqualToValue={(a: Row, b: Row) => a.value === b.value}
      onInputValueChange={(next: string) => {
        props.onValueChange(next);
        request(next.trim());
      }}
      onValueChange={(row: Row | null) => {
        if (row === null) return;
        setChosen(row);
        props.onValueChange(row.value);
        props.onPick?.(row.value);
      }}
    >
      <ComboboxPrimitive.Input
        className="ui-field-control"
        aria-label={props.label}
        placeholder={props.placeholder}
        autoComplete="off"
        autoFocus={props.autoFocus}
        {...(props.id === undefined ? {} : { id: props.id })}
      />
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner
          className="ui-menu-positioner"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <ComboboxPrimitive.Popup
            className="ui-menu"
            data-combobox=""
            aria-label={props.label}
            render={leavingPopup}
          >
            <ComboboxList
              status={status}
              emptyText={
                text === ""
                  ? (props.promptText ?? "Type to search")
                  : (props.emptyText ?? "No matches")
              }
            />
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}
