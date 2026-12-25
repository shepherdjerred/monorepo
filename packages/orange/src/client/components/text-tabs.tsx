import { Fragment } from "react";

/** A line of choices separated by bars, like Hacker News' own links. */
export function TextTabs<T extends string>(props: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly onSelect: (value: T) => void;
}) {
  return (
    <div className="hn-tabs" role="group" aria-label={props.label}>
      {props.options.map((option, index) => (
        <Fragment key={option.value}>
          {index > 0 && " | "}
          <button
            type="button"
            aria-pressed={props.value === option.value}
            onClick={() => {
              props.onSelect(option.value);
            }}
          >
            {option.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}
