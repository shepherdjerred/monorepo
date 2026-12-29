import { Field, fieldErrorMessage } from "@shepherdjerred/console-ui";
import type { ComponentProps } from "react";

/** What this needs of a TanStack Form field that holds a string. */
type TextFieldApi = {
  readonly state: {
    readonly value: string;
    readonly meta: Parameters<typeof fieldErrorMessage>[0];
  };
  readonly handleBlur: () => void;
  readonly handleChange: (value: string) => void;
};

/** A labelled text input bound to one string of a form. */
export function TextField({
  field,
  label,
  hint,
  id,
  ...input
}: Pick<ComponentProps<"input">, "inputMode" | "type" | "placeholder"> & {
  readonly field: TextFieldApi;
  readonly label: string;
  readonly hint?: string;
  readonly id?: string;
}): React.JSX.Element {
  return (
    <Field
      label={label}
      error={fieldErrorMessage(field.state.meta)}
      {...(id === undefined ? {} : { id })}
      {...(hint === undefined ? {} : { hint })}
    >
      {(control) => (
        <input
          autoComplete="off"
          {...input}
          {...control}
          value={field.state.value}
          onBlur={field.handleBlur}
          onChange={(event) => {
            field.handleChange(event.target.value);
          }}
        />
      )}
    </Field>
  );
}
