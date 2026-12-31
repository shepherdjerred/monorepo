import { CheckedInput } from "@shepherdjerred/finance/client/shell/checked-input.tsx";
import {
  SCORE_MODELS,
  scoreRange,
} from "@shepherdjerred/finance/engine/credit-scores.ts";
import { BUREAU_NAMES } from "./bureaus.ts";
import type { ScoreDraft } from "./score-draft.ts";

const OTHER = "other";

export function DateField({
  today,
  value,
  onChange,
}: {
  readonly today: string;
  readonly value: string;
  readonly onChange: (date: string) => void;
}) {
  return (
    <CheckedInput
      label="Date of the scores"
      problem="Pick a day that is not in the future."
      type="date"
      required
      max={today}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  );
}

/** What one bureau says: the score first, since the rest rarely changes. */
export function ScoreFields({
  draft,
  isRequired = false,
  onChange,
}: {
  readonly draft: ScoreDraft;
  readonly isRequired?: boolean;
  readonly onChange: (draft: ScoreDraft) => void;
}) {
  const { min, max } = scoreRange(draft.model);
  return (
    <fieldset className="score-fields">
      <legend>{BUREAU_NAMES[draft.bureau]}</legend>
      <CheckedInput
        label="Score"
        problem={`Write a whole number from ${String(min)} to ${String(max)}.`}
        type="number"
        inputMode="numeric"
        autoComplete="off"
        required={isRequired}
        min={min}
        max={max}
        step={1}
        value={draft.score}
        onChange={(event) => {
          onChange({ ...draft, score: event.target.value });
        }}
      />
      <label className="field">
        <span>Model</span>
        <select
          value={draft.isOtherModel ? OTHER : draft.model}
          onChange={(event) => {
            const isOtherModel = event.target.value === OTHER;
            onChange({
              ...draft,
              isOtherModel,
              model: isOtherModel ? "" : event.target.value,
            });
          }}
        >
          {SCORE_MODELS.map((model) => (
            <option key={model}>{model}</option>
          ))}
          <option value={OTHER}>Another model</option>
        </select>
      </label>
      {draft.isOtherModel ? (
        <CheckedInput
          label="Name of the model"
          problem="Write the model's name, as the site shows it."
          autoComplete="off"
          required={isRequired || draft.score !== ""}
          maxLength={60}
          value={draft.model}
          onChange={(event) => {
            onChange({ ...draft, model: event.target.value });
          }}
        />
      ) : null}
      <label className="field">
        <span>Where you read it (optional)</span>
        <input
          autoComplete="off"
          maxLength={100}
          value={draft.source}
          onChange={(event) => {
            onChange({ ...draft, source: event.target.value });
          }}
        />
      </label>
    </fieldset>
  );
}
