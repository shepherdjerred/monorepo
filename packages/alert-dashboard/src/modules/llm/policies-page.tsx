import {
  Banner,
  Button,
  Chip,
  CopyButton,
  ErrorSummary,
  Field,
  FormActions,
  Section,
  State,
  collectErrorSummary,
  fieldErrorMessage,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";

import { StaleNotice } from "#client/stale-notice.tsx";

import {
  llmKeysQuery,
  useCreateVirtualKey,
  useToggleVirtualKey,
} from "./api.ts";
import { LlmConsoleShell } from "./layout.tsx";
import { KillSwitchesSection } from "./policies-kill-switches.tsx";
import { AliasesSection, BudgetsSection } from "./policies-sections.tsx";
import { formatInt } from "./presentation.ts";
import {
  CreateVirtualKeyInputSchema,
  type VirtualKeyRecord,
} from "./schema.ts";

const VirtualKeyFormSchema = z.object({
  name: z.string().trim().min(1, "Enter a key name."),
  workload: z.string().trim().min(1, "Enter a workload name."),
  owner: z.string().trim().min(1, "Enter an owner."),
  allowedProvidersText: z.string(),
  allowedModelsText: z.string(),
  rpmLimitText: z
    .string()
    .refine(
      (val) =>
        val.trim() === "" ||
        (/^\d+$/u.test(val.trim()) && Number(val.trim()) > 0),
      "Enter a positive integer RPM limit or leave blank.",
    ),
  tpmLimitText: z
    .string()
    .refine(
      (val) =>
        val.trim() === "" ||
        (/^\d+$/u.test(val.trim()) && Number(val.trim()) > 0),
      "Enter a positive integer TPM limit or leave blank.",
    ),
});

const VIRTUAL_KEY_FIELD_IDS = {
  name: { label: "Name", fieldId: "llm-vk-name" },
  workload: { label: "Workload", fieldId: "llm-vk-workload" },
  owner: { label: "Owner", fieldId: "llm-vk-owner" },
  rpmLimitText: { label: "RPM limit", fieldId: "llm-vk-rpm" },
  tpmLimitText: { label: "TPM limit", fieldId: "llm-vk-tpm" },
} as const;

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function CreateVirtualKeySection() {
  const createKey = useCreateVirtualKey();
  const [plaintextKey, setPlaintextKey] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const form = useForm({
    defaultValues: {
      name: "",
      workload: "",
      owner: "jerred",
      allowedProvidersText: "anthropic, openai",
      allowedModelsText: "claude-sonnet-4-5, gpt-5.4",
      rpmLimitText: "60",
      tpmLimitText: "150000",
    },
    validators: { onSubmit: VirtualKeyFormSchema },
    onSubmit: async ({ value }) => {
      setSubmitError(null);
      const payloadResult = CreateVirtualKeyInputSchema.safeParse({
        name: value.name,
        workload: value.workload,
        owner: value.owner,
        allowed_providers: parseCsvList(value.allowedProvidersText),
        allowed_models: parseCsvList(value.allowedModelsText),
        rpm_limit:
          value.rpmLimitText.trim() === ""
            ? null
            : Number(value.rpmLimitText.trim()),
        tpm_limit:
          value.tpmLimitText.trim() === ""
            ? null
            : Number(value.tpmLimitText.trim()),
      });
      if (!payloadResult.success) {
        setSubmitError("Invalid virtual key specification.");
        return;
      }
      try {
        const created = await createKey.mutateAsync(payloadResult.data);
        setPlaintextKey(created.plaintext_key);
        form.reset();
      } catch (error: unknown) {
        setSubmitError(
          error instanceof Error ? error.message : "Failed to create key.",
        );
      }
    },
  });

  return (
    <Section title="Create Virtual Key">
      <div className="llm-form-box">
        {plaintextKey === null ? null : (
          <div className="llm-secret-box" role="status" aria-live="polite">
            <div>
              <strong>One-time plaintext key (copy now — shown once): </strong>
              <code className="ui-mono">{plaintextKey}</code>
            </div>
            <div className="ui-chips">
              <CopyButton text={plaintextKey} label="Copy key" variant="text" />
              <Button
                onClick={() => {
                  setPlaintextKey(null);
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}

        {submitError === null ? null : (
          <Banner severity="error" role="alert">
            {submitError}
          </Banner>
        )}

        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <form.Subscribe selector={(state) => state.fieldMeta}>
            {(fieldMeta) => (
              <ErrorSummary
                errors={collectErrorSummary(fieldMeta, VIRTUAL_KEY_FIELD_IDS)}
              />
            )}
          </form.Subscribe>

          <div className="llm-form-grid">
            <form.Field name="name">
              {(field) => (
                <Field
                  id={VIRTUAL_KEY_FIELD_IDS.name.fieldId}
                  label="Name"
                  error={fieldErrorMessage(field.state.meta)}
                >
                  {(control) => (
                    <input
                      {...control}
                      placeholder="e.g. hermes-worker"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => {
                        field.handleChange(event.target.value);
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>

            <form.Field name="workload">
              {(field) => (
                <Field
                  id={VIRTUAL_KEY_FIELD_IDS.workload.fieldId}
                  label="Workload"
                  error={fieldErrorMessage(field.state.meta)}
                >
                  {(control) => (
                    <input
                      {...control}
                      placeholder="e.g. agent-runtime"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => {
                        field.handleChange(event.target.value);
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>

            <form.Field name="owner">
              {(field) => (
                <Field
                  id={VIRTUAL_KEY_FIELD_IDS.owner.fieldId}
                  label="Owner"
                  error={fieldErrorMessage(field.state.meta)}
                >
                  {(control) => (
                    <input
                      {...control}
                      placeholder="jerred"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => {
                        field.handleChange(event.target.value);
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>

            {(
              [
                {
                  name: "allowedProvidersText",
                  label: "Allowed Providers",
                  hint: "Comma-separated (empty = all)",
                  numeric: false,
                },
                {
                  name: "allowedModelsText",
                  label: "Allowed Models",
                  hint: "Comma-separated (empty = all)",
                  numeric: false,
                },
                {
                  name: "rpmLimitText",
                  label: "RPM Limit",
                  hint: undefined,
                  numeric: true,
                },
                {
                  name: "tpmLimitText",
                  label: "TPM Limit",
                  hint: undefined,
                  numeric: true,
                },
              ] as const
            ).map((spec) => {
              const idSpec =
                spec.name === "rpmLimitText"
                  ? VIRTUAL_KEY_FIELD_IDS.rpmLimitText.fieldId
                  : spec.name === "tpmLimitText"
                    ? VIRTUAL_KEY_FIELD_IDS.tpmLimitText.fieldId
                    : undefined;
              return (
                <form.Field key={spec.name} name={spec.name}>
                  {(field) => (
                    <Field
                      label={spec.label}
                      {...(idSpec === undefined ? {} : { id: idSpec })}
                      {...(spec.hint === undefined ? {} : { hint: spec.hint })}
                      {...(spec.numeric
                        ? { error: fieldErrorMessage(field.state.meta) }
                        : {})}
                    >
                      {(control) => (
                        <input
                          {...control}
                          {...(spec.numeric
                            ? { inputMode: "numeric" as const }
                            : {})}
                          value={field.state.value}
                          {...(spec.numeric
                            ? { onBlur: field.handleBlur }
                            : {})}
                          onChange={(event) => {
                            field.handleChange(event.target.value);
                          }}
                        />
                      )}
                    </Field>
                  )}
                </form.Field>
              );
            })}
          </div>

          <form.Subscribe selector={(state) => state.isSubmitting}>
            {(pending) => (
              <FormActions
                submit="Issue Virtual Key"
                pending={pending || createKey.isPending}
              />
            )}
          </form.Subscribe>
        </form>
      </div>
    </Section>
  );
}

function VirtualKeysSection({
  keys,
}: {
  readonly keys: readonly VirtualKeyRecord[];
}) {
  const toggleKey = useToggleVirtualKey();

  return (
    <Section title="Virtual Keys" count={keys.length}>
      {toggleKey.error === null ? null : (
        <Banner severity="error" role="alert">
          {toggleKey.error.message}
        </Banner>
      )}
      {keys.length === 0 ? (
        <State kind="empty">No virtual keys issued yet.</State>
      ) : (
        <div className="llm-table-scroll">
          <table className="ui-table" aria-label="Virtual keys">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Prefix</th>
                <th scope="col">Workload</th>
                <th scope="col">Providers</th>
                <th scope="col">Models</th>
                <th scope="col" className="ui-num">
                  RPM / TPM
                </th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((keyRecord) => (
                <tr key={keyRecord.id}>
                  <th scope="row">{keyRecord.name}</th>
                  <td className="ui-mono">{keyRecord.key_prefix}</td>
                  <td>{keyRecord.workload}</td>
                  <td>
                    <div className="ui-chips">
                      {keyRecord.allowed_providers.length === 0 ? (
                        <Chip>all</Chip>
                      ) : (
                        keyRecord.allowed_providers.map((provider) => (
                          <Chip key={provider}>{provider}</Chip>
                        ))
                      )}
                    </div>
                  </td>
                  <td className="ui-mono" data-wrap>
                    {keyRecord.allowed_models.length === 0
                      ? "all"
                      : keyRecord.allowed_models.join(", ")}
                  </td>
                  <td className="ui-num">
                    {`${keyRecord.rpm_limit === null ? "—" : formatInt(keyRecord.rpm_limit)} / ${
                      keyRecord.tpm_limit === null
                        ? "—"
                        : formatInt(keyRecord.tpm_limit)
                    }`}
                  </td>
                  <td>
                    <Chip severity={keyRecord.enabled ? "ok" : "unknown"}>
                      {keyRecord.enabled ? "Enabled" : "Disabled"}
                    </Chip>
                  </td>
                  <td>
                    <Button
                      variant={keyRecord.enabled ? "default" : "primary"}
                      disabled={toggleKey.isPending}
                      onClick={() => {
                        toggleKey.mutate({
                          id: keyRecord.id,
                          body: { enabled: !keyRecord.enabled },
                        });
                      }}
                    >
                      {keyRecord.enabled ? "Disable" : "Enable"}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function LlmPoliciesPage(): React.JSX.Element {
  const keysQuery = useQuery(llmKeysQuery());
  const loadedKeys = Loaded.fromQuery(keysQuery, ["keys"]);

  return (
    <LlmConsoleShell
      title="Keys, Budgets & Aliases"
      currentPath="/llm/policies"
    >
      <CreateVirtualKeySection />

      <LoadingBlock
        values={{ keys: loadedKeys }}
        fallback={<State kind="loading">Loading virtual keys…</State>}
        renderError={(errors) => (
          <State kind="error">
            {`Unable to load virtual keys: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ keys }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Virtual keys" />
            <VirtualKeysSection keys={keys} />
            <BudgetsSection keys={keys} />
          </>
        )}
      </LoadingBlock>

      <AliasesSection />
      <KillSwitchesSection />
    </LlmConsoleShell>
  );
}
