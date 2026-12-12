import { RecurrenceBasis } from "@shepherdjerred/facet-protocol";
import { useId, useMemo, useState } from "react";
import {
  formatMonthDay,
  isCivilDay,
  type CivilDay,
} from "#workspace/civil-day.ts";
import {
  datePickerPresets,
  formatMonthYear,
  monthGrid,
  parseNaturalDateInput,
} from "#workspace/helpers/date-picker-helpers.ts";
import { Icon } from "./icons.tsx";

export type DatePickerResult = {
  dueDate: CivilDay;
  dueTime?: string;
  recurrenceRule?: string;
  recurrenceBasis?: RecurrenceBasis;
};

function initialMonth(
  value: string,
  today: CivilDay,
): { year: number; month: number } {
  const anchor = isCivilDay(value) ? value : today;
  return {
    year: Number(anchor.slice(0, 4)),
    month: Number(anchor.slice(5, 7)) - 1,
  };
}

export function DatePickerPanel(props: {
  today: CivilDay;
  value: string;
  time?: string | undefined;
  recurrenceRule?: string | undefined;
  recurrenceBasis?: RecurrenceBasis | undefined;
  showTime?: boolean | undefined;
  showRepeat?: boolean | undefined;
  onSelect: (next: DatePickerResult) => void;
  onClose?: (() => void) | undefined;
}) {
  const [nlText, setNlText] = useState("");
  const [monthState, setMonthState] = useState(() =>
    initialMonth(props.value, props.today),
  );
  const [time, setTime] = useState(props.time ?? "");
  const [repeat, setRepeat] = useState(props.recurrenceRule ?? "");
  const [basis, setBasis] = useState<RecurrenceBasis>(
    props.recurrenceBasis ?? RecurrenceBasis.Scheduled,
  );
  const nlInputId = useId();
  const timeInputId = useId();
  const repeatSelectId = useId();

  const presets = useMemo(() => datePickerPresets(props.today), [props.today]);
  const parsed = useMemo(
    () =>
      nlText.trim() === ""
        ? undefined
        : parseNaturalDateInput(nlText, props.today),
    [nlText, props.today],
  );
  const cells = useMemo(
    () => monthGrid(monthState.year, monthState.month),
    [monthState.year, monthState.month],
  );

  function commitDay(day: CivilDay, overrideTime?: string): void {
    const nextTime = day === "" ? "" : (overrideTime ?? time);
    props.onSelect({
      dueDate: day,
      ...(props.showTime === true ? { dueTime: nextTime } : {}),
      ...(props.showRepeat === true
        ? {
            recurrenceRule: day === "" ? "" : repeat,
            recurrenceBasis: basis,
          }
        : {}),
    });
    props.onClose?.();
  }

  function shiftMonth(delta: number): void {
    setMonthState((current) => {
      const shifted = new Date(
        Date.UTC(current.year, current.month + delta, 1),
      );
      return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() };
    });
  }

  return (
    <div className="date-picker">
      <div className="date-picker-nl">
        <label htmlFor={nlInputId} className="visually-hidden">
          Type a date
        </label>
        <input
          id={nlInputId}
          type="text"
          value={nlText}
          placeholder="Type a date (e.g. tomorrow, next fri)…"
          autoComplete="off"
          onChange={(event) => {
            setNlText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && parsed !== undefined) {
              event.preventDefault();
              commitDay(parsed.day, parsed.time);
            }
          }}
        />
        {parsed === undefined ? null : (
          <button
            type="button"
            className="date-picker-parsed"
            onClick={() => {
              commitDay(parsed.day, parsed.time);
            }}
          >
            <Icon name="calendar" />
            <span>
              {formatMonthDay(parsed.day)}
              {parsed.time === undefined ? "" : ` at ${parsed.time}`}
            </span>
          </button>
        )}
      </div>

      <ul className="date-picker-presets">
        {presets.map((preset) => (
          <li key={preset.id}>
            <button
              type="button"
              className={`date-preset${props.value === preset.day ? " is-active" : ""}`}
              onClick={() => {
                commitDay(preset.day);
              }}
            >
              <span
                className={`date-preset-dot preset-${preset.id}`}
                aria-hidden="true"
              />
              <span className="date-preset-label">{preset.label}</span>
              <span className="date-preset-hint">{preset.hint}</span>
            </button>
          </li>
        ))}
        {props.value === "" ? null : (
          <li>
            <button
              type="button"
              className="date-preset date-preset-clear"
              onClick={() => {
                commitDay("");
              }}
            >
              <Icon name="close" />
              <span className="date-preset-label">No date</span>
            </button>
          </li>
        )}
      </ul>

      <div className="date-picker-calendar">
        <div className="date-picker-month-nav">
          <span className="date-picker-month-label">
            {formatMonthYear(monthState.year, monthState.month)}
          </span>
          <div className="date-picker-month-actions">
            <button
              type="button"
              className="icon-button date-month-btn"
              aria-label="Previous month"
              onClick={() => {
                shiftMonth(-1);
              }}
            >
              <Icon name="chevron-left" />
            </button>
            <button
              type="button"
              className="icon-button date-month-btn"
              aria-label="Next month"
              onClick={() => {
                shiftMonth(1);
              }}
            >
              <Icon name="chevron-right" />
            </button>
          </div>
        </div>
        <div className="date-picker-weekdays" aria-hidden="true">
          <span>Su</span>
          <span>Mo</span>
          <span>Tu</span>
          <span>We</span>
          <span>Th</span>
          <span>Fr</span>
          <span>Sa</span>
        </div>
        <div className="date-picker-grid">
          {cells.map((cell) => {
            const isToday = cell.day === props.today;
            const isSelected = cell.day === props.value;
            return (
              <button
                key={cell.day}
                type="button"
                className={`date-cell${cell.inMonth ? "" : " is-outside"}${
                  isToday ? " is-today" : ""
                }${isSelected ? " is-selected" : ""}`}
                aria-label={formatMonthDay(cell.day)}
                aria-pressed={isSelected}
                onClick={() => {
                  commitDay(cell.day);
                }}
              >
                {cell.label}
              </button>
            );
          })}
        </div>
      </div>

      {props.showTime === true || props.showRepeat === true ? (
        <div className="date-picker-extras">
          {props.showTime === true ? (
            <label className="date-extra-row" htmlFor={timeInputId}>
              <span>Time</span>
              <input
                id={timeInputId}
                type="time"
                value={time}
                onChange={(event) => {
                  const next = event.target.value;
                  setTime(next);
                  if (props.value !== "") {
                    props.onSelect({
                      dueDate: props.value,
                      dueTime: next,
                      ...(props.showRepeat === true
                        ? { recurrenceRule: repeat, recurrenceBasis: basis }
                        : {}),
                    });
                  }
                }}
              />
            </label>
          ) : null}
          {props.showRepeat === true ? (
            <label className="date-extra-row" htmlFor={repeatSelectId}>
              <span>Repeat</span>
              <select
                id={repeatSelectId}
                value={repeat}
                onChange={(event) => {
                  const next = event.target.value;
                  setRepeat(next);
                  const effectiveDay =
                    props.value === "" ? props.today : props.value;
                  props.onSelect({
                    dueDate: effectiveDay,
                    ...(props.showTime === true ? { dueTime: time } : {}),
                    recurrenceRule: next,
                    recurrenceBasis: basis,
                  });
                }}
              >
                <option value="">No repeat</option>
                <option value="FREQ=DAILY">Daily</option>
                <option value="FREQ=WEEKLY">Weekly</option>
                <option value="FREQ=MONTHLY">Monthly</option>
                <option value="FREQ=YEARLY">Yearly</option>
              </select>
            </label>
          ) : null}
          {props.showRepeat === true && repeat !== "" ? (
            <label className="date-extra-row">
              <span>From</span>
              <select
                value={basis}
                onChange={(event) => {
                  const nextBasis =
                    event.target.value === RecurrenceBasis.Completion.toString()
                      ? RecurrenceBasis.Completion
                      : RecurrenceBasis.Scheduled;
                  setBasis(nextBasis);
                  props.onSelect({
                    dueDate: props.value === "" ? props.today : props.value,
                    ...(props.showTime === true ? { dueTime: time } : {}),
                    recurrenceRule: repeat,
                    recurrenceBasis: nextBasis,
                  });
                }}
              >
                <option value={RecurrenceBasis.Scheduled}>Scheduled</option>
                <option value={RecurrenceBasis.Completion}>Completion</option>
              </select>
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
