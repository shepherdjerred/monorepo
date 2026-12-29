/** Create or edit a virtual key. Only a new key can be named. */
import { Temporal } from "@js-temporal/polyfill";
import {
  collectErrorSummary,
  Combobox,
  Field,
} from "@shepherdjerred/console-ui";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";
import { z } from "zod";

import { errorTargets, FormFrame } from "#modules/llm/workbench/form-frame.tsx";
import { TextField } from "#modules/llm/workbench/text-field.tsx";
import { formatInt } from "#modules/llm/presentation.ts";
import {
  MAX_RATE_LIMIT,
  type CreateVirtualKeyInput,
  type VirtualKeyRecord,
} from "#modules/llm/schema.ts";
import type { UpdateKeyRequestSchema } from "#modules/llm/reports/query-schema.ts";

import {
  PROVIDER_OPTIONS,
  typedOption,
  useAliasOptions,
  useModelOptions,
} from "./model-options.ts";

const limit = z
  .string()
  .trim()
  .refine(
    (text) =>
      text === "" || (Number.isInteger(Number(text)) && Number(text) > 0),
    "Enter a whole number above 0, or leave it blank for no limit.",
  )
  .refine(
    (text) => !(Number(text) > MAX_RATE_LIMIT),
    `Enter ${formatInt(MAX_RATE_LIMIT)} or less, or leave it blank for no limit.`,
  );

export const KeyFormSchema = z.object({
  name: z.string().trim().min(1, "Enter a name."),
  workload: z.string().trim().min(1, "Enter the workload that uses the key."),
  owner: z.string().trim().min(1, "Enter an owner."),
  description: z.string(),
  providers: z.array(z.string()),
  models: z.array(z.string()),
  rpm: limit,
  tpm: limit,
  /** The last UTC day the key works, or blank. */
  expires: z.union([z.literal(""), z.iso.date("Enter a valid day.")]),
});
type KeyForm = z.infer<typeof KeyFormSchema>;

const NEW_KEY: KeyForm = {
  name: "",
  workload: "",
  owner: "",
  description: "",
  providers: [],
  models: [],
  rpm: "",
  tpm: "",
  expires: "",
};

export function keyToForm(key: VirtualKeyRecord): KeyForm {
  return {
    name: key.name,
    workload: key.workload,
    owner: key.owner,
    description: key.description ?? "",
    providers: [...key.allowed_providers],
    models: [...key.allowed_models],
    rpm: key.rpm_limit === null ? "" : String(key.rpm_limit),
    tpm: key.tpm_limit === null ? "" : String(key.tpm_limit),
    expires: key.expires_at == null ? "" : key.expires_at.slice(0, 10),
  };
}

function toLimit(text: string): number | null {
  return text.trim() === "" ? null : Number(text);
}

export function createKeyRequest(form: KeyForm): CreateVirtualKeyInput {
  return {
    name: form.name.trim(),
    workload: form.workload.trim(),
    owner: form.owner.trim(),
    allowed_providers: form.providers,
    allowed_models: form.models,
    rpm_limit: toLimit(form.rpm),
    tpm_limit: toLimit(form.tpm),
  };
}

function endOfDay(day: string): string {
  return Temporal.PlainDate.from(day)
    .add({ days: 1 })
    .toZonedDateTime("UTC")
    .subtract({ seconds: 1 })
    .toInstant()
    .toString();
}

/** An untouched expiry is left out: the form knows only its day. */
export function updateKeyRequest(
  key: VirtualKeyRecord,
  form: KeyForm,
): z.infer<typeof UpdateKeyRequestSchema> {
  return {
    workload: form.workload.trim(),
    owner: form.owner.trim(),
    description: form.description.trim(),
    allowed_providers: form.providers,
    allowed_models: form.models,
    rpm_limit: toLimit(form.rpm),
    tpm_limit: toLimit(form.tpm),
    ...(form.expires === keyToForm(key).expires
      ? {}
      : {
          expires_at: form.expires === "" ? null : endOfDay(form.expires),
        }),
  };
}

const TEXT_FIELDS = [
  { name: "name", id: "llm-key-name", label: "Name", on: "create" },
  { name: "workload", id: "llm-key-workload", label: "Workload", on: "both" },
  { name: "owner", id: "llm-key-owner", label: "Owner", on: "both" },
  {
    name: "description",
    id: "llm-key-description",
    label: "Description",
    on: "edit",
  },
] as const;
const LIMIT_FIELDS = [
  {
    name: "rpm",
    id: "llm-key-rpm",
    label: "Requests a minute",
    hint: "Blank for no limit",
    inputMode: "numeric",
    on: "both",
  },
  {
    name: "tpm",
    id: "llm-key-tpm",
    label: "Tokens a minute",
    hint: "Blank for no limit",
    inputMode: "numeric",
    on: "both",
  },
  {
    name: "expires",
    id: "llm-key-expires",
    label: "Works until the end of (UTC)",
    hint: "Blank if it never expires",
    type: "date",
    on: "edit",
  },
] as const;
const TARGETS = errorTargets([...TEXT_FIELDS, ...LIMIT_FIELDS]);

export function KeyEditor({
  initial,
  pending,
  failure,
  onSave,
}: {
  /** Null makes a new key. */
  readonly initial: VirtualKeyRecord | null;
  readonly pending: boolean;
  readonly failure: Error | null;
  readonly onSave: (form: KeyForm) => void;
}): React.JSX.Element {
  const mode = initial === null ? "create" : "edit";
  const form = useForm({
    defaultValues: initial === null ? NEW_KEY : keyToForm(initial),
    validationLogic: revalidateLogic(),
    validators: { onDynamic: KeyFormSchema },
    onSubmit: ({ value }) => {
      onSave(value);
    },
  });
  const meta = useSelector(form.store, (state) => state.fieldMeta);
  const models = useSelector(form.store, (state) => state.values.models);
  const aliases = useAliasOptions();
  const catalog = useModelOptions({ kept: models });
  const modelOptions = [
    ...aliases,
    ...catalog.filter(
      (option) => !aliases.some((alias) => alias.value === option.value),
    ),
  ];
  const shown = (field: { readonly on: "create" | "edit" | "both" }) =>
    field.on === "both" || field.on === mode;
  const texts = (specs: typeof TEXT_FIELDS | typeof LIMIT_FIELDS) =>
    specs
      .filter((spec) => shown(spec))
      .map(({ on: _on, ...spec }) => (
        <form.Field key={spec.name} name={spec.name}>
          {(field) => <TextField {...spec} field={field} />}
        </form.Field>
      ));
  return (
    <FormFrame
      label={initial === null ? "New key" : "Edit key"}
      errors={collectErrorSummary(meta, TARGETS)}
      failure={failure}
      submit={initial === null ? "Create key" : "Save key"}
      pending={pending}
      onSubmit={() => form.handleSubmit()}
    >
      {texts(TEXT_FIELDS)}
      <form.Field name="providers">
        {(field) => (
          <Field label="Allowed providers" hint="None selected allows all.">
            {(control) => (
              <Combobox
                multiple
                id={control.id}
                label="Allowed providers"
                options={PROVIDER_OPTIONS}
                value={field.state.value}
                onValueChange={field.handleChange}
                placeholder="All providers"
              />
            )}
          </Field>
        )}
      </form.Field>
      <form.Field name="models">
        {(field) => (
          <Field
            label="Allowed models"
            hint="None selected allows all. Type a prefix such as gpt-* to allow a family."
          >
            {(control) => (
              <Combobox
                multiple
                id={control.id}
                label="Allowed models"
                options={modelOptions}
                value={field.state.value}
                onValueChange={field.handleChange}
                placeholder="All models"
                onCreate={typedOption}
                createLabel={(query) => `Allow “${query}”`}
              />
            )}
          </Field>
        )}
      </form.Field>
      {texts(LIMIT_FIELDS)}
    </FormFrame>
  );
}
