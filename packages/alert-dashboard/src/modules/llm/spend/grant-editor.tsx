import { collectErrorSummary, Field } from "@shepherdjerred/console-ui";
import { revalidateLogic, useForm, useSelector } from "@tanstack/react-form";

import { rangeDays } from "#modules/llm/workbench/search.ts";
import type { Provider } from "#modules/llm/schema.ts";
import { errorTargets, FormFrame } from "#modules/llm/workbench/form-frame.tsx";
import { TextField } from "#modules/llm/workbench/text-field.tsx";

import { useCreateGrant } from "./api.ts";
import {
  GrantFormSchema,
  grantRequest,
  type GrantForm,
} from "./ledger-forms.ts";

const FIELDS = [
  {
    name: "amount",
    id: "llm-grant-amount",
    label: "Amount (USD)",
    inputMode: "decimal",
  },
  {
    name: "granted",
    id: "llm-grant-granted",
    label: "Added on (UTC)",
    type: "date",
  },
  {
    name: "expires",
    id: "llm-grant-expires",
    label: "Expires after (UTC)",
    type: "date",
    hint: "Blank if it never expires",
  },
  { name: "note", id: "llm-grant-note", label: "Note" },
] as const;

const TARGETS = errorTargets(FIELDS);

export function GrantEditor({
  provider,
  onDone,
}: {
  readonly provider: Provider;
  readonly onDone: () => void;
}): React.JSX.Element {
  const create = useCreateGrant();
  const defaultValues: GrantForm = {
    kind: "prepaid",
    amount: "",
    granted: rangeDays("1h").until,
    expires: "",
    note: "",
  };
  const form = useForm({
    defaultValues,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: GrantFormSchema },
    onSubmit: ({ value }) => {
      create.mutate(grantRequest(provider, value), { onSuccess: onDone });
    },
  });
  const meta = useSelector(form.store, (state) => state.fieldMeta);
  return (
    <FormFrame
      label="Add credit"
      errors={collectErrorSummary(meta, TARGETS)}
      failure={create.error}
      submit="Add credit"
      pending={create.isPending}
      onSubmit={() => form.handleSubmit()}
    >
      <form.Field name="kind">
        {(field) => (
          <Field label="Kind">
            {(control) => (
              <select
                {...control}
                value={field.state.value}
                onChange={(event) => {
                  field.handleChange(
                    event.target.value === "promo" ? "promo" : "prepaid",
                  );
                }}
              >
                <option value="prepaid">Prepaid (paid for)</option>
                <option value="promo">Promotional (free)</option>
              </select>
            )}
          </Field>
        )}
      </form.Field>
      {FIELDS.map((spec) => (
        <form.Field key={spec.name} name={spec.name}>
          {(field) => <TextField {...spec} field={field} />}
        </form.Field>
      ))}
    </FormFrame>
  );
}
