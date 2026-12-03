import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import type { FocusEventHandler } from "react";
import {
  SlotIcon,
  type IconSlot,
} from "@shepherdjerred/console-ui/components/icon-slot.tsx";
import { leavingPopup } from "@shepherdjerred/console-ui/components/overlays/leaving-popup.tsx";
import {
  flattenOptions,
  groupOptions,
  OptionContent,
  type PickerOptions,
} from "@shepherdjerred/console-ui/components/pickers/options.tsx";

export type SelectProps = {
  /** The accessible name; a visible `<label htmlFor={id}>` may also name it. */
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly options: PickerOptions;
  readonly id?: string;
  /** Submits the value with a form. */
  readonly name?: string;
  readonly disabled?: boolean;
  /** Shown while `value` matches no option. */
  readonly placeholder?: string;
  /** Id of the element describing the picker (a hint, a notice, problems). */
  readonly "aria-describedby"?: string | undefined;
  /** Marks the picker invalid: `aria-invalid` and the error border. */
  readonly invalid?: boolean;
  /**
   * Called once the list has finished opening or closing (after its exit
   * animation). Move focus on from here after a choice: Base UI returns
   * focus to the trigger as the list closes.
   */
  readonly onOpenChangeComplete?: (open: boolean) => void;
  /**
   * `field` (default) shows the chosen option's icon, label and a chevron;
   * `icon` only its icon (or the label of an option without one),
   * borderless, for a property on a list row or card; `label` stays the
   * accessible name.
   */
  readonly variant?: "field" | "icon";
  /**
   * A fixed face for a command bar, e.g. "Status" on a bulk bar: the
   * control always shows it and no value sticks, so picking the same value
   * twice runs twice.
   */
  readonly action?: { readonly label: string; readonly icon?: IconSlot };
  /** Fills the width of its column, e.g. in a form grid. */
  readonly fill?: boolean;
  /** -1 leaves the control to a row that opens it with a shortcut. */
  readonly tabIndex?: number;
  readonly onFocus?: FocusEventHandler<HTMLButtonElement>;
  /** `data-*` attributes for the control, e.g. `{ issue: "AI-12" }`. */
  readonly data?: Readonly<Record<string, string | undefined>>;
};

function dataAttributes(
  data: SelectProps["data"],
): Record<`data-${string}`, string | undefined> {
  return Object.fromEntries(
    Object.entries(data ?? {}).map(([key, value]) => [`data-${key}`, value]),
  );
}

/** The closed control's face: an action, the chosen option, or the placeholder. */
function TriggerFace({
  action,
  selected,
  placeholder,
}: {
  readonly action: SelectProps["action"];
  readonly selected: ReturnType<typeof flattenOptions>[number] | undefined;
  readonly placeholder: string;
}): React.JSX.Element {
  if (action !== undefined) {
    return (
      <>
        {action.icon === undefined ? null : (
          <SlotIcon icon={action.icon} className="ui-menu-icon" />
        )}
        <span className="ui-menu-text">
          <span className="ui-menu-label-text">{action.label}</span>
        </span>
      </>
    );
  }
  return selected === undefined ? (
    <span className="ui-picker-placeholder">{placeholder}</span>
  ) : (
    <OptionContent option={selected} compact />
  );
}

/**
 * The 28px picker for a short list of values: a status, a sort order. A
 * Base UI select, so every browser gets the same look and keyboard. Use
 * `Combobox` when the list is long enough to search. The control carries
 * the value as `data-value`. It is modal while open, as a native select
 * is: the page under it neither scrolls nor takes clicks, and Base UI's
 * focus guards stay out of the accessibility tree (axe `aria-hidden-focus`).
 */
export function Select({
  label,
  value,
  onValueChange,
  options,
  id,
  name,
  disabled = false,
  placeholder = "Choose…",
  "aria-describedby": describedBy,
  invalid = false,
  onOpenChangeComplete,
  variant = "field",
  action,
  fill = false,
  tabIndex,
  onFocus,
  data,
}: SelectProps): React.JSX.Element {
  const selected = flattenOptions(options).find(
    (option) => option.value === value,
  );
  return (
    <SelectPrimitive.Root
      value={action === undefined ? value : null}
      disabled={disabled}
      modal
      {...(onOpenChangeComplete === undefined ? {} : { onOpenChangeComplete })}
      {...(name === undefined ? {} : { name })}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
    >
      <SelectPrimitive.Trigger
        className="ui-picker"
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        data-variant={action === undefined ? variant : "action"}
        data-fill={fill ? "" : undefined}
        data-value={action === undefined ? value : undefined}
        title={variant === "icon" ? label : undefined}
        {...(id === undefined ? {} : { id })}
        {...(tabIndex === undefined ? {} : { tabIndex })}
        {...(onFocus === undefined ? {} : { onFocus })}
        {...dataAttributes(data)}
      >
        <span className="ui-picker-value">
          <TriggerFace
            action={action}
            selected={selected}
            placeholder={placeholder}
          />
        </span>
        {variant === "field" && action === undefined ? (
          <SelectPrimitive.Icon className="ui-picker-chevron">
            <ChevronDownIcon aria-hidden="true" />
          </SelectPrimitive.Icon>
        ) : null}
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner
          className="ui-menu-positioner"
          sideOffset={4}
          align="start"
          alignItemWithTrigger={false}
          collisionPadding={8}
        >
          <SelectPrimitive.Popup
            className="ui-menu"
            data-listbox=""
            render={leavingPopup}
          >
            <SelectPrimitive.List>
              {groupOptions(options).map((group) => (
                <SelectPrimitive.Group
                  key={group.label}
                  className="ui-menu-group"
                >
                  {group.label === "" ? null : (
                    <SelectPrimitive.GroupLabel className="ui-menu-label">
                      {group.label}
                    </SelectPrimitive.GroupLabel>
                  )}
                  {group.options.map((option) => (
                    <SelectPrimitive.Item
                      key={option.value}
                      value={option.value}
                      label={option.label}
                      disabled={option.disabled ?? false}
                      className="ui-menu-item"
                    >
                      <OptionContent option={option} />
                      <SelectPrimitive.ItemIndicator className="ui-menu-check">
                        <CheckIcon aria-hidden="true" />
                      </SelectPrimitive.ItemIndicator>
                    </SelectPrimitive.Item>
                  ))}
                </SelectPrimitive.Group>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
