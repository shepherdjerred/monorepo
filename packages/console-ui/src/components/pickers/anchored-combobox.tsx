import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { useRef } from "react";
import { leavingPopup } from "@shepherdjerred/console-ui/components/overlays/leaving-popup.tsx";
import { anchorFinalFocus } from "@shepherdjerred/console-ui/components/overlays/popover.tsx";
import {
  ComboboxList,
  keepUnfolding,
  showMore,
  type Row,
  type RowGroup,
} from "@shepherdjerred/console-ui/components/pickers/combobox-list.tsx";
import {
  useComboboxState,
  type ComboboxSourceProps,
} from "@shepherdjerred/console-ui/components/pickers/combobox-state.ts";

type AnchoredBaseProps = ComboboxSourceProps & {
  /** The row, menu item or shortcut target the list opens at. */
  readonly anchor: Element;
  readonly open: boolean;
  /** Choosing a single value, Escape or a click outside asks to close. */
  readonly onOpenChange: (open: boolean) => void;
  /** Fires once the list has finished opening, or fading out. */
  readonly onOpenChangeComplete?: (open: boolean) => void;
  /** With nothing typed, 1–9 choose the first nine options, as in Linear. */
  readonly numbered?: boolean;
};

export type AnchoredComboboxSingleProps = AnchoredBaseProps & {
  readonly multiple?: false;
  readonly value: string | null;
  readonly onValueChange: (value: string) => void;
};

export type AnchoredComboboxMultipleProps = AnchoredBaseProps & {
  readonly multiple: true;
  readonly value: readonly string[];
  /** Values only some of several records have; choosing one sets it on all. */
  readonly mixed?: readonly string[];
  readonly onValueChange: (values: string[]) => void;
};

export type AnchoredComboboxProps =
  | AnchoredComboboxSingleProps
  | AnchoredComboboxMultipleProps;

/** The options 1–9 choose: plain options in list order. */
function numberedValues(groups: readonly RowGroup[]): string[] {
  return groups
    .flatMap((group) => group.items)
    .filter((row) => row.kind === "option" && row.disabled !== true)
    .slice(0, 9)
    .map((row) => row.value);
}

function digitOf(event: React.KeyboardEvent): number | undefined {
  if (event.metaKey || event.ctrlKey || event.altKey) return undefined;
  return /^[1-9]$/u.test(event.key) ? Number(event.key) : undefined;
}

/** Selecting toggles a value; a mixed one is set on every record. */
function toggled(
  values: readonly string[],
  value: string,
  mixed: readonly string[],
): string[] {
  return values.includes(value) && !mixed.includes(value)
    ? values.filter((known) => known !== value)
    : [...values.filter((known) => known !== value), value];
}

/**
 * A searchable list that opens at an element the app names, not at a
 * trigger of its own: a row's property, a context-menu item, the record a
 * shortcut acts on. The search line takes focus; focus returns to the
 * anchor while it is still there. Single choices close it; `multiple`
 * toggles values and stays open, drawing `mixed` ones with a dash. Options
 * may be a function of the typed text, and a group's `more` row unfolds it.
 */
export function AnchoredCombobox(
  props: AnchoredComboboxProps,
): React.JSX.Element {
  const state = useComboboxState(props);
  const input = useRef<HTMLInputElement>(null);
  const unfolding = useRef(false);
  const multiple = props.multiple === true;
  const mixed = multiple ? (props.mixed ?? []) : [];
  const values: readonly string[] = multiple
    ? props.value
    : props.value === null
      ? []
      : [props.value];
  const numbered = props.numbered === true ? numberedValues(state.groups) : [];

  function pick(value: string): void {
    if (props.multiple === true) {
      props.onValueChange(toggled(props.value, value, mixed));
      return;
    }
    props.onValueChange(value);
  }

  async function choose(row: Row): Promise<void> {
    if (showMore(row)) {
      unfolding.current = true;
      return;
    }
    if (row.kind === "create") {
      const created = await state.create(row);
      state.typed("");
      if (created !== undefined) pick(created.value);
      return;
    }
    state.remember(row);
    pick(row.value);
  }

  const shared = {
    ...state.root,
    open: props.open,
    onOpenChange: (
      open: boolean,
      details: ComboboxPrimitive.Root.ChangeEventDetails,
    ) => {
      if (keepUnfolding(unfolding, open, details)) return;
      if (multiple && !open && details.reason === "item-press") {
        details.cancel();
        return;
      }
      state.opened(open);
      props.onOpenChange(open);
    },
    ...(props.onOpenChangeComplete === undefined
      ? {}
      : { onOpenChangeComplete: props.onOpenChangeComplete }),
  };

  const body = (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        className="ui-menu-positioner"
        anchor={props.anchor}
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={8}
      >
        <ComboboxPrimitive.Popup
          className="ui-menu"
          data-combobox=""
          aria-label={props.label}
          render={leavingPopup}
          initialFocus={input}
          finalFocus={anchorFinalFocus(props.anchor)}
        >
          <ComboboxPrimitive.Input
            ref={input}
            className="ui-combobox-search"
            aria-label={props.label}
            placeholder={props.placeholder ?? "Search…"}
            {...(props.id === undefined ? {} : { id: props.id })}
            onKeyDown={(event) => {
              const digit = digitOf(event);
              const value =
                digit === undefined ? undefined : numbered[digit - 1];
              if (value === undefined || state.query !== "") return;
              event.preventDefault();
              pick(value);
              if (!multiple) props.onOpenChange(false);
            }}
          />
          <ComboboxList
            status={state.status}
            emptyText={state.emptyText}
            mixed={new Set(mixed)}
            numbered={numbered}
          />
        </ComboboxPrimitive.Popup>
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );

  const selected = values.map((value) => state.findOption(value));
  if (multiple) {
    return (
      <ComboboxPrimitive.Root
        {...shared}
        multiple
        value={selected}
        onValueChange={(rows: Row[]) => {
          const before = new Set(values);
          const after = new Set(rows.map(({ value }) => value));
          const changed =
            rows.find((row) => !before.has(row.value)) ??
            selected.find((row) => !after.has(row.value));
          if (changed !== undefined) void choose(changed);
        }}
      >
        {body}
      </ComboboxPrimitive.Root>
    );
  }
  return (
    <ComboboxPrimitive.Root
      {...shared}
      value={selected[0] ?? null}
      onValueChange={(row: Row | null) => {
        if (row !== null) void choose(row);
      }}
    >
      {body}
    </ComboboxPrimitive.Root>
  );
}
