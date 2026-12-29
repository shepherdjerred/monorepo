import { useId } from "react";

import {
  DEFAULT_RANGE,
  RANGES,
  RANGE_LABELS,
  RANGE_TITLES,
  useWorkbench,
} from "./search.ts";

/** The time range of every report on the page, as one row of radio buttons. */
export function RangePicker(): React.JSX.Element {
  const name = useId();
  const { search, update } = useWorkbench();
  const current = search.range ?? DEFAULT_RANGE;
  return (
    <fieldset className="llm-range">
      <legend className="ui-sr-only">Time range</legend>
      {RANGES.map((range) => (
        <label
          key={range}
          className="llm-range-option"
          title={RANGE_TITLES[range]}
        >
          <input
            type="radio"
            className="ui-sr-only"
            name={name}
            value={range}
            checked={range === current}
            onChange={() => {
              update({ range }, { replace: true });
            }}
          />
          {RANGE_LABELS[range]}
        </label>
      ))}
    </fieldset>
  );
}
