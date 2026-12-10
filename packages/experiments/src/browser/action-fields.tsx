import { Checkbox, Fieldset, RadioGroup } from "@shepherdjerred/console-ui";
import { useState } from "react";

import type {
  Experiment,
  ExperimentLink,
  FlagChange,
} from "@shepherdjerred/experiments/contract";
import { TextArea, TextInput, fieldText } from "./fields.tsx";
import { DECISIONS } from "./presentation.tsx";

const LINK_TYPES = [
  { value: "tracker", label: "Tracker issue" },
  { value: "flag", label: "Flag" },
  { value: "url", label: "URL" },
] as const;

export function LinkFields() {
  const [kind, setKind] = useState("tracker");
  return (
    <Fieldset legend="Reference">
      <RadioGroup
        label="Reference type"
        name="linkKind"
        value={kind}
        onValueChange={setKind}
        options={LINK_TYPES}
      />
      {kind === "tracker" && (
        <TextInput
          label="Tracker issue ID"
          name="issue"
          hint="Use the team key and issue number, for example AI-123."
          required
          pattern="[A-Za-z][A-Za-z0-9]*-[1-9][0-9]*"
          maxLength={32}
          autoCapitalize="characters"
          spellCheck={false}
        />
      )}
      {kind === "flag" && <FlagFields />}
      {kind === "url" && (
        <>
          <TextInput label="Link label" name="label" required maxLength={200} />
          <TextInput
            label="Link URL"
            name="url"
            type="url"
            hint="Use an HTTP or HTTPS URL."
            required
            maxLength={2048}
            pattern="https?://.+"
            spellCheck={false}
          />
        </>
      )}
    </Fieldset>
  );
}

function FlagFields({ prefix = "" }: { readonly prefix?: string }) {
  return (
    <>
      <TextInput
        label="Flag deployment"
        name={prefix + "deployment"}
        hint="Use the catalog and stage shown in Flags, for example toolkit/prod."
        required
        maxLength={150}
        spellCheck={false}
      />
      <TextInput
        label="Flag key"
        name={prefix + "key"}
        required
        maxLength={150}
        spellCheck={false}
      />
    </>
  );
}

export function readLink(form: FormData): ExperimentLink | undefined {
  switch (fieldText(form, "linkKind")) {
    case "tracker":
      return { kind: "tracker", issue: fieldText(form, "issue").toUpperCase() };
    case "flag":
      return {
        kind: "flag",
        deployment: fieldText(form, "deployment"),
        key: fieldText(form, "key"),
      };
    case "url":
      return {
        kind: "url",
        label: fieldText(form, "label"),
        url: fieldText(form, "url"),
      };
    default:
      return undefined;
  }
}

export function EvidenceFields() {
  const [withLink, setWithLink] = useState(false);
  const [withFlagChange, setWithFlagChange] = useState(false);
  return (
    <>
      <TextArea label="Observation" name="note" required />
      <Checkbox
        name="includeLink"
        label="Include a reference"
        checked={withLink}
        onCheckedChange={setWithLink}
      />
      {withLink && <LinkFields />}
      <Checkbox
        name="includeFlagChange"
        label="Record an observed flag change"
        checked={withFlagChange}
        onCheckedChange={setWithFlagChange}
      />
      {withFlagChange && (
        <Fieldset legend="Flag change">
          <FlagFields prefix="change-" />
          <TextInput label="Before" name="before" maxLength={8000} />
          <TextInput label="After" name="after" maxLength={8000} />
          <TextInput
            label="Flag revision"
            name="flagRevision"
            type="number"
            min={0}
            step={1}
            required
          />
          <TextInput
            label="Change time (your local time)"
            name="changedAt"
            type="datetime-local"
            required
          />
        </Fieldset>
      )}
    </>
  );
}

export function readFlagChange(form: FormData): FlagChange | undefined {
  if (!form.has("includeFlagChange")) return undefined;
  return {
    deployment: fieldText(form, "change-deployment"),
    key: fieldText(form, "change-key"),
    before: fieldText(form, "before"),
    after: fieldText(form, "after"),
    revision: Number(fieldText(form, "flagRevision")),
    changedAt: new Date(fieldText(form, "changedAt")).toISOString(),
  };
}

const OUTCOME_OPTIONS = (
  ["keep", "revert", "inconclusive", "extend"] as const
).map((value) => ({ value, label: DECISIONS[value] }));

export function ReviewFields({
  experiment,
}: {
  readonly experiment: Experiment;
}) {
  const [outcome, setOutcome] = useState<string>();
  return (
    <>
      <Fieldset legend="Outcome">
        <RadioGroup
          label="Outcome"
          name="outcome"
          required
          value={outcome ?? ""}
          onValueChange={setOutcome}
          options={OUTCOME_OPTIONS}
        />
      </Fieldset>
      {outcome === "extend" && (
        <TextInput
          label="New review date"
          name="reviewDate"
          type="date"
          hint={
            experiment.reviewDate === null
              ? undefined
              : `Choose a date after ${experiment.reviewDate}.`
          }
          required
        />
      )}
      <TextArea label="Rationale" name="rationale" required />
    </>
  );
}
