import {
  Field,
  FieldError,
  Label,
} from "@scout-for-lol/design-system/components/forms/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@scout-for-lol/design-system/components/forms/select";

type Option = { value: string; label: string; disabled?: boolean };

/** A labelled dropdown for the new report and new competition forms. */
export function LabelledSelect(props: {
  id: string;
  name: string;
  label: string;
  value: string;
  options?: readonly Option[];
  /** Headed runs of options, listed after `options`. */
  groups?: readonly { label: string; options: readonly Option[] }[];
  /** Shown while `value` is empty. */
  placeholder?: string;
  error?: string | undefined;
  disabled?: boolean;
  onValueChange: (value: string) => void;
}) {
  const errorId = `${props.id}-error`;
  return (
    <Field>
      <Label htmlFor={props.id}>{props.label}</Label>
      <Select
        name={props.name}
        value={props.value}
        disabled={props.disabled ?? false}
        onValueChange={(value) => {
          // Radix reports "" while its hidden select has no options yet.
          if (value !== "") props.onValueChange(value);
        }}
      >
        <SelectTrigger
          id={props.id}
          {...(props.error === undefined
            ? {}
            : { "aria-invalid": true, "aria-describedby": errorId })}
        >
          <SelectValue placeholder={props.placeholder} />
        </SelectTrigger>
        <SelectContent className="scout-friendly w-[var(--radix-select-trigger-width)]">
          {props.options?.map((option) => (
            <Item key={option.value} option={option} />
          ))}
          {props.groups?.map((group) => (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map((option) => (
                <Item key={option.value} option={option} />
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {props.error === undefined ? null : (
        <FieldError id={errorId}>{props.error}</FieldError>
      )}
    </Field>
  );
}

function Item({ option }: { option: Option }) {
  return (
    <SelectItem value={option.value} disabled={option.disabled ?? false}>
      {option.label}
    </SelectItem>
  );
}
