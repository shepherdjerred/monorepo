import { useId, useState } from "react";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import type { GuideFormatCatalogEntry } from "#shared/quality-guide/view.ts";
import { IconButton } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge } from "#client/ui/feedback.tsx";
import { TextField } from "#client/ui/forms/field.tsx";
import {
  filterGuideFormats,
  resolveFormatDisplay,
} from "./format-picker-model.ts";
import type { ScoreRow } from "./profile-model.ts";
import styles from "./quality.module.css";

const cx = classNames(styles);
const MAX_VISIBLE_RESULTS = 12;

function FormatOptionList({
  id,
  options,
  activeIndex,
  onHover,
  onPick,
}: {
  id: string;
  options: readonly GuideFormatCatalogEntry[];
  activeIndex: number;
  onHover: (index: number) => void;
  onPick: (entry: GuideFormatCatalogEntry) => void;
}) {
  if (options.length === 0) {
    return (
      <p className={cx("scoresEmpty")}>
        No matching TRaSH custom formats found.
      </p>
    );
  }
  return (
    <ul
      id={id}
      className={cx("pickerList")}
      role="listbox"
      aria-label="Matching TRaSH custom formats"
    >
      {options.map((entry, index) => (
        <li
          key={entry.trashId}
          id={`${id}-opt-${String(index)}`}
          role="option"
          aria-selected={index === activeIndex}
          className={cx("pickerOption")}
          data-active={index === activeIndex ? "true" : undefined}
          onMouseEnter={() => {
            onHover(index);
          }}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            onPick(entry);
          }}
        >
          <span className={cx("pickerOptionMain")}>
            <span className={cx("pickerOptionName")}>{entry.name}</span>
            <Badge>{entry.category}</Badge>
          </span>
          <span className={cx("pickerOptionMeta")}>
            {entry.defaultScore === null
              ? "Unscored"
              : `Default ${String(entry.defaultScore)}`}
            <PlusIcon aria-hidden="true" size={14} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Searchable named TRaSH custom format override picker. Owners search by
 * human format name (e.g. DV, HDR, Remux, LQ, x265) instead of 32-char hex IDs.
 */
export function FormatOverridePicker({
  formats,
  rows,
  onChange,
  loading = false,
}: {
  formats: readonly GuideFormatCatalogEntry[];
  rows: readonly ScoreRow[];
  onChange: (rows: ScoreRow[]) => void;
  loading?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [status, setStatus] = useState("");
  const excluded = new Set(rows.map((row) => row.key));
  const matches = filterGuideFormats(formats, query, excluded);
  const visible = matches.slice(0, MAX_VISIBLE_RESULTS);
  const clampedActive =
    visible.length === 0 ? -1 : Math.min(activeIndex, visible.length - 1);

  function addFormat(entry: GuideFormatCatalogEntry) {
    if (excluded.has(entry.trashId)) return;
    const score = String(entry.defaultScore ?? 0);
    onChange([...rows, { id: crypto.randomUUID(), key: entry.trashId, score }]);
    setQuery("");
    setActiveIndex(0);
    setOpen(false);
    setStatus(`Added override for ${entry.name}.`);
  }

  function updateScore(rowId: string, score: string) {
    onChange(rows.map((row) => (row.id === rowId ? { ...row, score } : row)));
  }

  function removeRow(index: number, label: string) {
    onChange(rows.filter((_, position) => position !== index));
    setStatus(`Removed override for ${label}.`);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && visible.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => (current + 1) % visible.length);
    } else if (event.key === "ArrowUp" && visible.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex(
        (current) => (current - 1 + visible.length) % visible.length,
      );
    } else if (open && event.key === "Enter" && clampedActive >= 0) {
      event.preventDefault();
      const chosen = visible[clampedActive];
      if (chosen !== undefined) addFormat(chosen);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  const listboxId = `${id}-listbox`;
  const helpId = `${id}-help`;
  return (
    <fieldset className={cx("scores")} aria-describedby={helpId}>
      <legend className={cx("scoresLegend")}>Score overrides</legend>
      <p className={cx("scoresHelp")} id={helpId}>
        Search TRaSH custom formats by name (for example DV, HDR, Remux, LQ, or
        x265) to set your own score. Overrides stay in place through daily
        updates; with none, the guide’s scores and the shared library’s rules
        apply.
      </p>
      {rows.length === 0 ? (
        <p className={cx("scoresEmpty")}>
          No overrides. The guide’s scores apply.
        </p>
      ) : (
        <ul className={cx("scoreList")} aria-label="Active score overrides">
          {rows.map((row, index) => {
            const display = resolveFormatDisplay(row.key, formats);
            return (
              <li className={cx("overrideRow")} key={row.id}>
                <div className={cx("overrideInfo")}>
                  <span className={cx("overrideName")}>{display.name}</span>
                  <span className={cx("overrideMeta")}>
                    {display.category === null ? (
                      <Badge tone="warn">Custom ID</Badge>
                    ) : (
                      <Badge>{display.category}</Badge>
                    )}
                    {display.defaultScore !== null && (
                      <span>Default {String(display.defaultScore)}</span>
                    )}
                  </span>
                </div>
                <TextField
                  label={`Score for ${display.name}`}
                  hideLabel
                  name={`overrides.${row.id}.score`}
                  type="number"
                  step="1"
                  min={-100_000}
                  max={100_000}
                  value={row.score}
                  onChange={(event) => {
                    updateScore(row.id, event.target.value);
                  }}
                  required
                  requiredMessage="Enter a whole-number score."
                  width="full"
                />
                <IconButton
                  label={`Remove ${display.name}`}
                  onClick={() => {
                    removeRow(index, display.name);
                  }}
                >
                  <XIcon aria-hidden="true" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      <div className={cx("picker")}>
        <label className={cx("pickerLabel")} htmlFor={`${id}-search`}>
          Add TRaSH custom format override
        </label>
        <div className={cx("pickerInputWrap")}>
          <SearchIcon
            aria-hidden="true"
            size={16}
            className={cx("pickerIcon")}
          />
          <input
            id={`${id}-search`}
            className={cx("pickerInput")}
            type="search"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={
              open && clampedActive >= 0
                ? `${listboxId}-opt-${String(clampedActive)}`
                : undefined
            }
            placeholder={
              loading
                ? "Loading TRaSH formats…"
                : "Search formats (e.g. DV, HDR, Remux, LQ, x265)…"
            }
            value={query}
            onFocus={() => {
              setOpen(true);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
              setOpen(true);
            }}
            onKeyDown={handleKeyDown}
          />
        </div>
        {open && (
          <FormatOptionList
            id={listboxId}
            options={visible}
            activeIndex={clampedActive}
            onHover={setActiveIndex}
            onPick={addFormat}
          />
        )}
        {open && matches.length > MAX_VISIBLE_RESULTS && (
          <p className={cx("scoresHelp")}>
            Showing {String(MAX_VISIBLE_RESULTS)} of {String(matches.length)}{" "}
            matching formats. Type more to narrow results.
          </p>
        )}
      </div>
      <p className="sr-only" role="status">
        {status}
      </p>
    </fieldset>
  );
}
