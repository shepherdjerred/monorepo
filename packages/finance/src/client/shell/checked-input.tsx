import { type ComponentProps, useId, useState } from "react";

/**
 * A field that says what is wrong once a person has finished with it, not
 * while they type. The browser decides, from `pattern`, `min` and the like.
 */
export function CheckedInput({
  label,
  problem,
  ...input
}: Omit<
  ComponentProps<"input">,
  "aria-invalid" | "aria-describedby" | "onBlur" | "onInvalid"
> & {
  readonly label: string;
  /** What is wrong and how to put it right. */
  readonly problem: string;
}) {
  const problemId = useId();
  const [isWrong, setIsWrong] = useState(false);
  const check = (element: HTMLInputElement) => {
    setIsWrong(element.matches(":user-invalid"));
  };
  return (
    <div className="field">
      <label>
        <span>{label}</span>
        <input
          {...input}
          aria-invalid={isWrong}
          aria-describedby={isWrong ? problemId : undefined}
          onChange={(event) => {
            input.onChange?.(event);
            if (isWrong) check(event.currentTarget);
          }}
          onBlur={(event) => {
            check(event.currentTarget);
          }}
          onInvalid={() => {
            setIsWrong(true);
          }}
        />
      </label>
      <div aria-live="polite">
        {isWrong ? (
          <p id={problemId} className="bad">
            {problem}
          </p>
        ) : null}
      </div>
    </div>
  );
}
