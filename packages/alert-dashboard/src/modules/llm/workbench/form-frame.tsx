import {
  Banner,
  ErrorSummary,
  FormActions,
  type ErrorSummaryItem,
} from "@shepherdjerred/console-ui";
import type { ReactNode } from "react";

/** A short form in the inspector, with its problems on top. */
export function FormFrame({
  label,
  errors,
  failure,
  submit,
  pending,
  onSubmit,
  children,
}: {
  readonly label: string;
  readonly errors: readonly ErrorSummaryItem[];
  /** Why the gateway refused the last try. */
  readonly failure: Error | null;
  readonly submit: string;
  readonly pending: boolean;
  readonly onSubmit: () => Promise<void>;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <form
      noValidate
      className="llm-form ui-inset"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit();
      }}
    >
      <ErrorSummary errors={errors} />
      {failure === null ? null : (
        <Banner severity="error" role="alert">
          {failure.message}
        </Banner>
      )}
      {children}
      <FormActions submit={submit} pending={pending} />
    </form>
  );
}

/** Tells `ErrorSummary` where each field is, from the specs that draw them. */
export function errorTargets(
  specs: readonly {
    readonly name: string;
    readonly label: string;
    readonly id: string;
  }[],
): Record<string, { readonly label: string; readonly fieldId: string }> {
  return Object.fromEntries(
    specs.map(({ name, label, id }) => [name, { label, fieldId: id }]),
  );
}
