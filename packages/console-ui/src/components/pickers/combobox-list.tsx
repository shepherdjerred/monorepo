import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { CheckIcon, ChevronsUpDownIcon, MinusIcon } from "lucide-react";
import type { RefObject } from "react";
import {
  flattenOptions,
  groupOptions,
  matchesOption,
  OptionContent,
  type PickerOption,
  type PickerOptions,
} from "@shepherdjerred/console-ui/components/pickers/options.tsx";
import { ICONS } from "@shepherdjerred/console-ui/icons.ts";

const AddIcon = ICONS.add;

/**
 * One row of a combobox list: an option, the "Create …" row for what was
 * typed, or a group's "N more" row.
 */
export type Row = PickerOption & {
  readonly kind: "option" | "create" | "more";
  /** A "more" row's action. */
  readonly onShow?: () => void;
};

export type RowGroup = {
  readonly key: string;
  readonly label: string;
  readonly items: readonly Row[];
};

/** How the create row is offered: `onCreate` and its text. */
export type CreateRow = {
  readonly onCreate:
    | ((
        query: string,
      ) => PickerOption | undefined | Promise<PickerOption | undefined>)
    | undefined;
  readonly createLabel: ((query: string) => string) | undefined;
};

/** Create rows carry the typed text after this prefix as their value. */
export const CREATE_VALUE = "\u0000create";

export function asRow(option: PickerOption): Row {
  return { ...option, kind: "option" };
}

/** The groups to list: the options, each group's "more" row, then the create row. */
export function rowGroups(
  source: PickerOptions,
  query: string,
  create: CreateRow,
): RowGroup[] {
  const groups = groupOptions(source).map((group) => ({
    key: group.label,
    label: group.label,
    items: [
      ...group.options.map((option) => asRow(option)),
      ...(group.more === undefined
        ? []
        : [
            {
              value: `\u0000more${group.label}`,
              label: group.more.label,
              kind: "more" as const,
              onShow: group.more.onShow,
            },
          ]),
    ],
  }));
  const typed = query.trim();
  const exists = flattenOptions(source).some(
    (option) => option.label.toLowerCase() === typed.toLowerCase(),
  );
  if (typed === "" || exists || create.onCreate === undefined) return groups;
  const text = create.createLabel?.(typed) ?? `Create “${typed}”`;
  return [
    ...groups,
    {
      key: CREATE_VALUE,
      label: "",
      items: [
        { value: `${CREATE_VALUE}${typed}`, label: text, kind: "create" },
      ],
    },
  ];
}

/** Static options filter by every typed word; create and more rows always show. */
export function filterRow(row: Row, query: string): boolean {
  return row.kind !== "option" || matchesOption(row, query);
}

/** Runs a "more" row's action; true when the row was one. */
export function showMore(row: Row | undefined): boolean {
  if (row?.kind !== "more") return false;
  row.onShow?.();
  return true;
}

/**
 * Keeps the list open through the press that chose a "more" row (set
 * `unfolding` when choosing it); true when the close was cancelled.
 */
export function keepUnfolding(
  unfolding: RefObject<boolean>,
  open: boolean,
  details: ComboboxPrimitive.Root.ChangeEventDetails,
): boolean {
  const unfold = unfolding.current;
  unfolding.current = false;
  if (open || !unfold || details.reason !== "item-press") return false;
  details.cancel();
  return true;
}

/** The typed text a create row stands for. */
export function createdQuery(row: Row): string {
  return row.value.slice(CREATE_VALUE.length);
}

function RowIndicator({
  row,
  mixed,
}: {
  readonly row: Row;
  readonly mixed: boolean;
}): React.JSX.Element | null {
  if (row.kind !== "option") return null;
  if (mixed) {
    return (
      <span className="ui-menu-check" data-mixed="">
        <MinusIcon aria-hidden="true" />
      </span>
    );
  }
  return (
    <ComboboxPrimitive.ItemIndicator className="ui-menu-check">
      <CheckIcon aria-hidden="true" />
    </ComboboxPrimitive.ItemIndicator>
  );
}

function RowContent({ row }: { readonly row: Row }): React.JSX.Element {
  if (row.kind === "option") return <OptionContent option={row} />;
  const Icon = row.kind === "create" ? AddIcon : ChevronsUpDownIcon;
  return (
    <>
      <Icon className="ui-menu-icon" aria-hidden="true" />
      <span className="ui-menu-text">{row.label}</span>
    </>
  );
}

export type ComboboxListProps = {
  readonly status: string | null;
  readonly emptyText: string;
  /** Values some but not all of several records have: a dash, not a check. */
  readonly mixed?: ReadonlySet<string> | undefined;
  /** Option values in the order 1–9 pick them; each shows its digit. */
  readonly numbered?: readonly string[] | undefined;
};

/** The list every combobox shares: status, empty line, groups and rows. */
export function ComboboxList({
  status,
  emptyText,
  mixed,
  numbered = [],
}: ComboboxListProps): React.JSX.Element {
  return (
    <>
      <ComboboxPrimitive.Status className="ui-combobox-status">
        {status}
      </ComboboxPrimitive.Status>
      <ComboboxPrimitive.Empty className="ui-combobox-empty">
        {status === null ? emptyText : null}
      </ComboboxPrimitive.Empty>
      <ComboboxPrimitive.List className="ui-combobox-list">
        {(group: RowGroup) => (
          <ComboboxPrimitive.Group
            key={group.key}
            items={group.items}
            className="ui-menu-group"
          >
            {group.label === "" ? null : (
              <ComboboxPrimitive.GroupLabel className="ui-menu-label">
                {group.label}
              </ComboboxPrimitive.GroupLabel>
            )}
            <ComboboxPrimitive.Collection>
              {(row: Row) => {
                const digit =
                  row.kind === "option" ? numbered.indexOf(row.value) : -1;
                return (
                  <ComboboxPrimitive.Item
                    key={row.value}
                    value={row}
                    disabled={row.disabled ?? false}
                    className="ui-menu-item"
                    data-create={row.kind === "create" ? "" : undefined}
                    data-more={row.kind === "more" ? "" : undefined}
                  >
                    <RowContent row={row} />
                    <RowIndicator
                      row={row}
                      mixed={mixed?.has(row.value) ?? false}
                    />
                    {digit === -1 ? null : (
                      <span className="ui-menu-digit" aria-hidden="true">
                        {digit + 1}
                      </span>
                    )}
                  </ComboboxPrimitive.Item>
                );
              }}
            </ComboboxPrimitive.Collection>
          </ComboboxPrimitive.Group>
        )}
      </ComboboxPrimitive.List>
    </>
  );
}
