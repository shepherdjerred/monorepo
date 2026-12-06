import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { ChevronDownIcon } from "lucide-react";
import { useRef } from "react";
import { leavingPopup } from "@shepherdjerred/console-ui/components/overlays/leaving-popup.tsx";
import {
  AnchoredCombobox,
  type AnchoredComboboxProps,
} from "@shepherdjerred/console-ui/components/pickers/anchored-combobox.tsx";
import {
  ComboboxInput,
  type ComboboxInputProps,
} from "@shepherdjerred/console-ui/components/pickers/combobox-input.tsx";
import {
  ComboboxList,
  keepUnfolding,
  showMore,
  type Row,
} from "@shepherdjerred/console-ui/components/pickers/combobox-list.tsx";
import {
  useComboboxState,
  type ComboboxSourceProps,
} from "@shepherdjerred/console-ui/components/pickers/combobox-state.ts";
import { OptionContent } from "@shepherdjerred/console-ui/components/pickers/options.tsx";
import { ICONS } from "@shepherdjerred/console-ui/icons.ts";

const CloseIcon = ICONS.close;

/** The trigger modes take neither an anchor nor free text. */
type OwnTrigger = {
  readonly anchor?: never;
  readonly freeText?: never;
};

export type ComboboxSingleProps = ComboboxSourceProps &
  OwnTrigger & {
    readonly multiple?: false;
    readonly value: string | null;
    readonly onValueChange: (value: string | null) => void;
  };

export type ComboboxMultipleProps = ComboboxSourceProps &
  OwnTrigger & {
    readonly multiple: true;
    readonly value: readonly string[];
    readonly onValueChange: (values: string[]) => void;
  };

/**
 * Single or multiple with its own trigger; `anchor` (`AnchoredComboboxProps`)
 * to open at an element the app names; `freeText` (`ComboboxInputProps`) for
 * a text field that suggests.
 */
export type ComboboxProps =
  | ComboboxSingleProps
  | ComboboxMultipleProps
  | (AnchoredComboboxProps & { readonly freeText?: never })
  | (ComboboxInputProps & { readonly anchor?: never });

function SingleCombobox(props: ComboboxSingleProps): React.JSX.Element {
  const state = useComboboxState(props);
  const selected = props.value === null ? null : state.findOption(props.value);
  // A "more" row unfolds its group; the press that chose it does not close.
  const unfolding = useRef(false);
  async function choose(row: Row | null): Promise<void> {
    if (row === null) {
      props.onValueChange(null);
    } else if (row.kind === "create") {
      const created = await state.create(row);
      if (created !== undefined) props.onValueChange(created.value);
    } else if (showMore(row)) {
      unfolding.current = true;
    } else {
      state.remember(row);
      props.onValueChange(row.value);
    }
  }
  return (
    <ComboboxPrimitive.Root
      {...state.root}
      value={selected}
      onValueChange={(row: Row | null) => {
        void choose(row);
      }}
      onOpenChange={(open, details) => {
        if (keepUnfolding(unfolding, open, details)) return;
        state.opened(open);
      }}
    >
      <ComboboxPrimitive.Trigger
        className="ui-picker"
        aria-label={props.label}
        {...(props.id === undefined ? {} : { id: props.id })}
      >
        <span className="ui-picker-value">
          {selected === null ? (
            <span className="ui-picker-placeholder">
              {props.placeholder ?? "Choose…"}
            </span>
          ) : (
            <OptionContent option={selected} compact />
          )}
        </span>
        <ComboboxPrimitive.Icon className="ui-picker-chevron">
          <ChevronDownIcon aria-hidden="true" />
        </ComboboxPrimitive.Icon>
      </ComboboxPrimitive.Trigger>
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
            <ComboboxPrimitive.Input
              className="ui-combobox-search"
              aria-label={props.label}
              placeholder="Search…"
            />
            <ComboboxList status={state.status} emptyText={state.emptyText} />
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}

function MultipleCombobox(props: ComboboxMultipleProps): React.JSX.Element {
  const state = useComboboxState(props);
  const selected = props.value.map((value) => state.findOption(value));
  // Creation is async and the picker stays usable meanwhile: add the new
  // value to the selection as it is when creation finishes, not as it was.
  const latest = useRef(props);
  latest.current = props;
  async function choose(rows: readonly Row[]): Promise<void> {
    if (rows.some((row) => showMore(row))) return;
    const create = rows.find((row) => row.kind === "create");
    if (create !== undefined) {
      const created = await state.create(create);
      if (created !== undefined) {
        const now = latest.current;
        if (!now.value.includes(created.value)) {
          now.onValueChange([...now.value, created.value]);
        }
      }
      return;
    }
    for (const row of rows) state.remember(row);
    props.onValueChange(rows.map((row) => row.value));
  }
  return (
    <ComboboxPrimitive.Root
      {...state.root}
      multiple
      value={selected}
      onValueChange={(rows: Row[]) => {
        void choose(rows);
      }}
      onOpenChange={(open, details) => {
        // Several values are picked from one opening.
        if (!open && details.reason === "item-press") {
          details.cancel();
          return;
        }
        state.opened(open);
      }}
    >
      <ComboboxPrimitive.InputGroup className="ui-picker" data-multiple="">
        <ComboboxPrimitive.Chips className="ui-combobox-chips">
          {selected.map((row) => (
            <ComboboxPrimitive.Chip
              key={row.value}
              className="ui-chip"
              data-kind="tag"
              aria-label={row.label}
            >
              {row.label}
              <ComboboxPrimitive.ChipRemove
                className="ui-combobox-chip-remove"
                aria-label={`Remove ${row.label}`}
              >
                <CloseIcon aria-hidden="true" />
              </ComboboxPrimitive.ChipRemove>
            </ComboboxPrimitive.Chip>
          ))}
          <ComboboxPrimitive.Input
            className="ui-combobox-input"
            aria-label={props.label}
            placeholder={
              selected.length > 0 ? "" : (props.placeholder ?? "Search…")
            }
            {...(props.id === undefined ? {} : { id: props.id })}
          />
        </ComboboxPrimitive.Chips>
      </ComboboxPrimitive.InputGroup>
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
            <ComboboxList status={state.status} emptyText={state.emptyText} />
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}

/**
 * A searchable picker for long lists. Single: a 28px control that opens a
 * list with its own search line. Multiple: chips inside the control, each
 * removable with its × or Backspace. Options may be grouped, loaded as
 * typed (`loadOptions`) and extended with a "Create …" row (`onCreate`).
 * With `anchor` the same list opens at a row, menu item or shortcut's
 * target instead (`AnchoredCombobox`); with `freeText` the control is a
 * text field that suggests (`ComboboxInput`).
 */
export function Combobox(props: ComboboxProps): React.JSX.Element {
  if (props.freeText === true) return <ComboboxInput {...props} />;
  if (props.anchor !== undefined) return <AnchoredCombobox {...props} />;
  return props.multiple === true ? (
    <MultipleCombobox {...props} />
  ) : (
    <SingleCombobox {...props} />
  );
}
