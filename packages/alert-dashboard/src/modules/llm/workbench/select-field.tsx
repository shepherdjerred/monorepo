import { Field, Select, type PickerOption } from "@shepherdjerred/console-ui";

/** A labelled choice from a fixed list. */
export function SelectField({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly options: readonly PickerOption[];
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <Field label={label} {...(hint === undefined ? {} : { hint })}>
      {(control) => (
        <Select
          id={control.id}
          aria-describedby={control["aria-describedby"]}
          label={label}
          value={value}
          onValueChange={onChange}
          options={options}
          fill
        />
      )}
    </Field>
  );
}
