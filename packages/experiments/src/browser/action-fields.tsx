import { Checkbox, Fieldset, RadioGroup } from "@shepherdjerred/console-ui";
import { useState } from "react";

import type {
  Experiment,
  ExperimentLink,
  FlagChange,
} from "@shepherdjerred/experiments/contract";
import { TextArea, TextInput, fieldText } from "./fields.tsx";
import { DECISIONS } from "./presentation.tsx";

type DraftFieldProps = {
  readonly draft?: Readonly<Record<string, string>> | undefined;
  readonly onDraftFieldChange?:
    | ((name: string, value: string | undefined) => void)
    | undefined;
};

const LINK_TYPES = [
  { value: "tracker", label: "Tracker issue" },
  { value: "flag", label: "Flag" },
  { value: "url", label: "URL" },
] as const;

export function LinkFields({
  draft,
  onDraftFieldChange,
}: DraftFieldProps = {}) {
  const [kind, setKind] = useState(draft?.["linkKind"] ?? "tracker");
  return (
    <Fieldset legend="Reference">
      <RadioGroup
        label="Reference type"
        name="linkKind"
        value={kind}
        onValueChange={(next) => {
          setKind(next);
          onDraftFieldChange?.("linkKind", next);
        }}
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
          defaultValue={draft?.["issue"]}
        />
      )}
      {kind === "flag" && <FlagFields draft={draft} />}
      {kind === "url" && (
        <>
          <TextInput
            label="Link label"
            name="label"
            required
            maxLength={200}
            defaultValue={draft?.["label"]}
          />
          <TextInput
            label="Link URL"
            name="url"
            type="url"
            hint="Use an HTTP or HTTPS URL."
            required
            maxLength={2048}
            pattern="https?://.+"
            spellCheck={false}
            defaultValue={draft?.["url"]}
          />
        </>
      )}
    </Fieldset>
  );
}

function FlagFields({
  prefix = "",
  draft,
}: {
  readonly prefix?: string;
  readonly draft?: Readonly<Record<string, string>> | undefined;
}) {
  return (
    <>
      <TextInput
        label="Flag deployment"
        name={prefix + "deployment"}
        hint="Use the catalog and stage shown in Flags, for example toolkit/prod."
        required
        maxLength={150}
        spellCheck={false}
        defaultValue={draft?.[prefix + "deployment"]}
      />
      <TextInput
        label="Flag key"
        name={prefix + "key"}
        required
        maxLength={150}
        spellCheck={false}
        defaultValue={draft?.[prefix + "key"]}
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

export function EvidenceFields({
  draft,
  onDraftFieldChange,
}: DraftFieldProps = {}) {
  const [withLink, setWithLink] = useState(
    draft?.["includeLink"] !== undefined && draft["includeLink"] !== "",
  );
  const [withFlagChange, setWithFlagChange] = useState(
    draft?.["includeFlagChange"] !== undefined &&
      draft["includeFlagChange"] !== "",
  );
  return (
    <>
      <TextArea
        label="Observation"
        name="note"
        required
        defaultValue={draft?.["note"]}
      />
      <Checkbox
        name="includeLink"
        label="Include a reference"
        checked={withLink}
        onCheckedChange={(checked) => {
          setWithLink(checked);
          onDraftFieldChange?.("includeLink", checked ? "on" : undefined);
        }}
      />
      {withLink && (
        <LinkFields draft={draft} onDraftFieldChange={onDraftFieldChange} />
      )}
      <Checkbox
        name="includeFlagChange"
        label="Record an observed flag change"
        checked={withFlagChange}
        onCheckedChange={(checked) => {
          setWithFlagChange(checked);
          onDraftFieldChange?.("includeFlagChange", checked ? "on" : undefined);
        }}
      />
      {withFlagChange && (
        <Fieldset legend="Flag change">
          <FlagFields prefix="change-" draft={draft} />
          <TextInput
            label="Before"
            name="before"
            maxLength={8000}
            defaultValue={draft?.["before"]}
          />
          <TextInput
            label="After"
            name="after"
            maxLength={8000}
            defaultValue={draft?.["after"]}
          />
          <TextInput
            label="Flag revision"
            name="flagRevision"
            type="number"
            min={0}
            step={1}
            required
            defaultValue={draft?.["flagRevision"]}
          />
          <TextInput
            label="Change time (your local time)"
            name="changedAt"
            type="datetime-local"
            required
            defaultValue={draft?.["changedAt"]}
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

export function HandoffFields({
  experiment,
}: {
  readonly experiment: Experiment;
}) {
  return (
    <>
      <TextInput
        label="New owner"
        name="toOwner"
        hint={`Currently owned by ${experiment.owner}. Supply the next operator or agent actor key.`}
        required
        maxLength={200}
        spellCheck={false}
      />
      <TextArea label="Handoff note (optional)" name="note" />
    </>
  );
}

export function ReviewFields({
  experiment,
  draft,
  onDraftFieldChange,
}: {
  readonly experiment: Experiment;
} & DraftFieldProps) {
  const [outcome, setOutcome] = useState<string | undefined>(
    draft?.["outcome"] === undefined || draft["outcome"] === ""
      ? undefined
      : draft["outcome"],
  );
  const needsWaiver =
    experiment.evidenceCount === 0 &&
    (outcome === "keep" || outcome === "revert");
  return (
    <>
      <Fieldset legend="Outcome">
        <RadioGroup
          label="Outcome"
          name="outcome"
          required
          value={outcome ?? ""}
          onValueChange={(next) => {
            setOutcome(next);
            onDraftFieldChange?.("outcome", next);
          }}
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
          defaultValue={draft?.["reviewDate"]}
        />
      )}
      <TextArea
        label="Rationale"
        name="rationale"
        required
        defaultValue={draft?.["rationale"]}
      />
      {needsWaiver && (
        <TextArea
          label="Evidence waiver reason"
          name="waiveEvidenceReason"
          hint="No evidence is recorded yet. Add evidence first, or explain why this decision waives the evidence requirement."
          required
          defaultValue={draft?.["waiveEvidenceReason"]}
        />
      )}
    </>
  );
}
