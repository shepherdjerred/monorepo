import { Field, Textarea } from "@shepherdjerred/console-ui";

/** A labelled text input, or a textarea when `multiline`. */
export function TextField({
  name,
  label,
  hint,
  multiline = false,
  required = false,
  ...rest
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly multiline?: boolean;
  readonly required?: boolean;
  readonly type?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly defaultValue?: string | undefined;
}): React.JSX.Element {
  return (
    <Field
      label={required ? `${label} (required)` : label}
      {...(hint === undefined ? {} : { hint })}
    >
      {(control) =>
        multiline ? (
          <Textarea
            {...control}
            {...rest}
            name={name}
            required={required}
            rows={3}
          />
        ) : (
          <input {...control} {...rest} name={name} required={required} />
        )
      }
    </Field>
  );
}
