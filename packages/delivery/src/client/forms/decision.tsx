import { useId, useRef, useState, type ReactNode } from "react";
import { Field, Textarea } from "@shepherdjerred/console-ui";
import { Notice } from "#client/components/notices.tsx";

/**
 * The reason a human decision records. It is controlled, so it survives a
 * refused request; `require` checks it before a decision is sent or asked
 * about, and when it is missing says so at the field and focuses it.
 */
export function useReason() {
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();
  function require(missing: string) {
    if (value.trim() !== "") {
      setProblem(null);
      return true;
    }
    setProblem(missing);
    field.current?.focus();
    return false;
  }
  return {
    value: value.trim(),
    field: { value, setValue, problem, setProblem, field, fieldId },
    require,
  };
}

/**
 * A required reason, marked as required, as console-ui's `Field`: what is
 * wrong with it is the field's error, which describes the textarea.
 */
export function ReasonField({
  reason,
  placeholder,
}: {
  reason: ReturnType<typeof useReason>;
  placeholder: string;
}) {
  const { value, setValue, problem, setProblem, field, fieldId } = reason.field;
  return (
    <Field
      id={fieldId}
      label="Reason (required)"
      {...(problem === null ? {} : { error: problem })}
    >
      {(control) => (
        <Textarea
          {...control}
          // Textarea adds the field look itself; the control's class would repeat it.
          className=""
          ref={field}
          name="reason"
          required
          maxLength={4000}
          rows={3}
          value={value}
          onChange={(event) => {
            setValue(event.currentTarget.value);
            if (event.currentTarget.value.trim() !== "") setProblem(null);
          }}
          placeholder={placeholder}
        />
      )}
    </Field>
  );
}

/** Focus the element as it mounts; stable, so a later render does not move focus again. */
function focusOnMount(node: HTMLElement | null) {
  node?.focus();
}

/**
 * What a decision just did, stated where focus lands: the form that took it
 * leaves the page, and focus would otherwise drop to the document.
 */
export function DecisionOutcome({ text }: { text: string }) {
  return (
    <Notice tone="success" role="status" focusOnMount={focusOnMount}>
      {text}
    </Notice>
  );
}

/**
 * The buttons a decision form ends with, in console-ui's form actions row,
 * and the line that says a decision is being recorded.
 */
export function DecisionActions({
  pending,
  children,
}: {
  pending: boolean;
  children: ReactNode;
}) {
  return (
    <div className="ui-form-actions decision-actions">
      {pending && (
        <span className="ui-form-actions-status" role="status">
          Recording decision…
        </span>
      )}
      {children}
    </div>
  );
}
