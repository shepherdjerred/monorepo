import { useId, useRef, useState } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import {
  Banner,
  Button,
  Chip,
  Field,
  Fieldset,
  IconButton,
  Select,
  Switch,
  Textarea,
  type PickerOptions,
} from "@shepherdjerred/console-ui";
import type {
  BooleanFlagValue,
  VariantFlagValue,
} from "@shepherdjerred/feature-flags/evaluate.ts";
import {
  addConstraint,
  addSegment,
  removeConstraint,
  removeSegment,
  setBooleanDefault,
  setConstraintField,
  setSegmentResult,
  setVariantValue,
  type ValueKind,
} from "./model.ts";
import {
  modelValueNotice,
  type ModelStatus,
  type ValueChoice,
  type ValueChoices,
} from "./value-choices.ts";

/*
 * The Form mode's controls: a boolean flag's default and segments, and a
 * variant's stored string in a control that fits its encoding.
 */

type SegmentIdentity = {
  readonly id: number;
  readonly constraintIds: readonly number[];
};

type SegmentKeyState = {
  readonly nextId: number;
  readonly segments: readonly SegmentIdentity[];
};

function syncSegmentKeys(
  prev: SegmentKeyState,
  flag: BooleanFlagValue,
): SegmentKeyState {
  let nextId = prev.nextId;
  const segments = flag.rollouts.map((rollout, rolloutIndex) => {
    const existing = prev.segments[rolloutIndex];
    const id = existing?.id ?? nextId++;
    const constraintIds = rollout.constraints.map(
      (_, constraintIndex) =>
        existing?.constraintIds[constraintIndex] ?? nextId++,
    );
    return { id, constraintIds };
  });
  return { nextId, segments };
}

export function BooleanFields({
  flag,
  onChange,
}: {
  flag: BooleanFlagValue;
  onChange: (flag: BooleanFlagValue) => void;
}) {
  const [keyState, setKeyState] = useState<SegmentKeyState>(() =>
    syncSegmentKeys({ nextId: 1, segments: [] }, flag),
  );
  const segmentKeys = syncSegmentKeys(keyState, flag).segments;

  return (
    <>
      <Fieldset legend="Default">
        <Switch
          label="On when no segment matches"
          checked={flag.default}
          onCheckedChange={(checked) => {
            onChange(setBooleanDefault(flag, checked));
          }}
        />
      </Fieldset>
      <Fieldset legend="Segments">
        {flag.rollouts.length === 0 ? (
          <p className="ui-muted">No segments.</p>
        ) : null}
        {flag.rollouts.map((rollout, rolloutIndex) => {
          const identity = segmentKeys[rolloutIndex];
          const segmentKey = identity?.id ?? 0;
          return (
            <Fieldset
              legend={`Segment ${String(rolloutIndex + 1)}`}
              key={segmentKey}
            >
              <p className="ui-chips" aria-label="Constraints">
                {rollout.constraints.map((constraint, constraintIndex) => (
                  <Chip
                    key={identity?.constraintIds[constraintIndex]}
                    label={constraint.property || "…"}
                    value={constraint.value || "…"}
                  />
                ))}
              </p>
              {rollout.constraints.map((constraint, constraintIndex) => (
                <div
                  className="fl-constraint"
                  key={identity?.constraintIds[constraintIndex]}
                >
                  <Field label="Property">
                    {(control) => (
                      <input
                        {...control}
                        value={constraint.property}
                        required
                        onChange={(event) => {
                          onChange(
                            setConstraintField(flag, {
                              rolloutIndex,
                              constraintIndex,
                              field: "property",
                              value: event.target.value,
                            }),
                          );
                        }}
                      />
                    )}
                  </Field>
                  <Field label="Value">
                    {(control) => (
                      <input
                        {...control}
                        value={constraint.value}
                        required
                        onChange={(event) => {
                          onChange(
                            setConstraintField(flag, {
                              rolloutIndex,
                              constraintIndex,
                              field: "value",
                              value: event.target.value,
                            }),
                          );
                        }}
                      />
                    )}
                  </Field>
                  <IconButton
                    icon={Trash2Icon}
                    label={`Remove constraint ${String(constraintIndex + 1)} of segment ${String(rolloutIndex + 1)}`}
                    disabled={rollout.constraints.length === 1}
                    onClick={() => {
                      const nextFlag = removeConstraint(
                        flag,
                        rolloutIndex,
                        constraintIndex,
                      );
                      setKeyState((prev) => {
                        const synced = syncSegmentKeys(prev, flag);
                        return {
                          ...synced,
                          segments: synced.segments.map((seg, i) =>
                            i === rolloutIndex
                              ? {
                                  ...seg,
                                  constraintIds: seg.constraintIds.filter(
                                    (_, j) => j !== constraintIndex,
                                  ),
                                }
                              : seg,
                          ),
                        };
                      });
                      onChange(nextFlag);
                    }}
                  />
                </div>
              ))}
              <Switch
                label="Segment result is on"
                checked={rollout.result}
                onCheckedChange={(checked) => {
                  onChange(setSegmentResult(flag, rolloutIndex, checked));
                }}
              />
              <div className="fl-actions">
                <Button
                  type="button"
                  onClick={() => {
                    const nextFlag = addConstraint(flag, rolloutIndex);
                    setKeyState((prev) => syncSegmentKeys(prev, nextFlag));
                    onChange(nextFlag);
                  }}
                >
                  <PlusIcon aria-hidden="true" />
                  Add constraint
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    const nextFlag = removeSegment(flag, rolloutIndex);
                    setKeyState((prev) => {
                      const synced = syncSegmentKeys(prev, flag);
                      return {
                        ...synced,
                        segments: synced.segments.filter(
                          (_, i) => i !== rolloutIndex,
                        ),
                      };
                    });
                    onChange(nextFlag);
                  }}
                >
                  Remove segment
                </Button>
              </div>
            </Fieldset>
          );
        })}
        <div className="fl-actions">
          <Button
            type="button"
            onClick={() => {
              const nextFlag = addSegment(flag);
              setKeyState((prev) => syncSegmentKeys(prev, nextFlag));
              onChange(nextFlag);
            }}
          >
            <PlusIcon aria-hidden="true" />
            Add segment
          </Button>
        </div>
      </Fieldset>
    </>
  );
}

type VariantFieldProps = {
  flag: VariantFlagValue;
  onChange: (flag: VariantFlagValue) => void;
  describedBy: string | undefined;
  invalid: boolean;
};

/**
 * The stored string in a typed control: a select for closed choices or
 * catalog models, a number field for `number` encodings, a wrapping text
 * area for JSON text, a text field otherwise.
 */
export function VariantFields({
  kind,
  ...props
}: VariantFieldProps & { kind: ValueKind }) {
  const choices = kind.kind === "managed" ? kind.choices : undefined;
  if (choices === undefined) return <TypedField {...props} kind={kind} />;
  return choices.closed ? (
    <ClosedChoiceField {...props} values={choices.values} />
  ) : (
    <ModelChoiceField {...props} choices={choices} />
  );
}

/** One of the schema's `enum`/`const` values; a stored outsider stays visible. */
function ClosedChoiceField({
  flag,
  onChange,
  describedBy,
  invalid,
  values,
}: VariantFieldProps & { values: readonly ValueChoice[] }) {
  const allowed = values.some((choice) => choice.value === flag.value);
  const options: PickerOptions = [
    ...(allowed
      ? []
      : [
          {
            value: flag.value,
            label: `${flag.value === "" ? "(empty)" : flag.value} (not allowed)`,
          },
        ]),
    ...values.map((choice) => ({ value: choice.value, label: choice.label })),
  ];
  return (
    <Field label="Value">
      {(control) => (
        <Select
          id={control.id}
          label="Value"
          aria-describedby={describedBy}
          invalid={invalid}
          value={flag.value}
          options={options}
          onValueChange={(next) => {
            onChange(setVariantValue(flag, next));
          }}
        />
      )}
    </Field>
  );
}

/** Whitespace makes this an impossible model id, so it never collides with one. */
const CUSTOM = " custom";

const STATUS_GROUPS: readonly {
  readonly status: ModelStatus;
  readonly label: string;
}[] = [
  { status: "current", label: "Current" },
  { status: "preview", label: "Preview" },
  { status: "deprecated", label: "Deprecated" },
];

function modelOptions(
  choices: Extract<ValueChoices, { closed: false }>,
): PickerOptions {
  return [
    ...STATUS_GROUPS.flatMap(({ status, label }) => {
      const group = choices.values.filter((choice) => choice.status === status);
      return group.length === 0
        ? []
        : [
            {
              label,
              options: group.map((choice) => ({
                value: choice.value,
                label: `${choice.label} · ${choice.value}`,
              })),
            },
          ];
    }),
    { label: "Other", options: [{ value: CUSTOM, label: "Custom…" }] },
  ];
}

/**
 * A catalog model the flag's consumer can route, or "Custom…" with a text
 * field for a model the catalog does not list yet. A stored value outside the
 * list opens on Custom, and a risky value gets a warning.
 */
function ModelChoiceField({
  flag,
  onChange,
  describedBy,
  invalid,
  choices,
}: VariantFieldProps & {
  choices: Extract<ValueChoices, { closed: false }>;
}) {
  const listed = choices.values.some((choice) => choice.value === flag.value);
  // Typing a listed id into the custom field keeps the field, not the select.
  const [customChosen, setCustomChosen] = useState(false);
  const noticeId = useId();
  const customField = useRef<HTMLInputElement>(null);
  const focusCustom = useRef(false);
  const custom = customChosen || !listed;
  const notice = modelValueNotice(choices, flag.value);
  const described =
    [describedBy, notice === undefined ? undefined : noticeId]
      .filter((id) => id !== undefined)
      .join(" ") || undefined;
  return (
    <div className="fl-choice">
      <Field label="Model">
        {(control) => (
          <Select
            id={control.id}
            label="Model"
            aria-describedby={described}
            invalid={invalid && !custom}
            value={custom ? CUSTOM : flag.value}
            options={modelOptions(choices)}
            onOpenChangeComplete={(open) => {
              // Base UI returns focus to the trigger as the list closes;
              // after choosing Custom, move on to the id field.
              if (open || !focusCustom.current) return;
              focusCustom.current = false;
              customField.current?.focus();
            }}
            onValueChange={(next) => {
              if (next === CUSTOM) {
                focusCustom.current = true;
                setCustomChosen(true);
                return;
              }
              setCustomChosen(false);
              onChange(setVariantValue(flag, next));
            }}
          />
        )}
      </Field>
      {custom ? (
        <Field label="Custom model id">
          {(control) => (
            <input
              {...control}
              ref={customField}
              aria-describedby={described}
              aria-invalid={invalid ? true : undefined}
              value={flag.value}
              spellCheck={false}
              autoComplete="off"
              className={`${control.className} ui-mono`}
              onChange={(event) => {
                setCustomChosen(true);
                onChange(setVariantValue(flag, event.target.value));
              }}
            />
          )}
        </Field>
      ) : null}
      {notice === undefined ? null : (
        <div id={noticeId} role="note" data-model-notice="">
          <Banner severity="warning">{notice}</Banner>
        </div>
      )}
    </div>
  );
}

/** A free-form control that fits the value's encoding. */
function TypedField({
  flag,
  kind,
  onChange,
  describedBy,
  invalid,
}: VariantFieldProps & { kind: ValueKind }) {
  const encoding = kind.kind === "managed" ? kind.encoding : "string";
  const label = encoding === "json" ? "Value (stored JSON text)" : "Value";
  return (
    <Field label={label}>
      {({ className, ...control }) => {
        const props = {
          ...control,
          "aria-describedby": describedBy,
          "aria-invalid": invalid ? true : undefined,
          value: flag.value,
          spellCheck: false,
        };
        if (encoding === "json") {
          return (
            <Textarea
              {...props}
              className="ui-mono"
              rows={4}
              onChange={(event) => {
                onChange(setVariantValue(flag, event.target.value));
              }}
            />
          );
        }
        return (
          <input
            {...props}
            className={className}
            type={encoding === "number" ? "number" : "text"}
            step={encoding === "number" ? "any" : undefined}
            inputMode={encoding === "number" ? "decimal" : undefined}
            autoComplete="off"
            onChange={(event) => {
              onChange(setVariantValue(flag, event.target.value));
            }}
          />
        );
      }}
    </Field>
  );
}
