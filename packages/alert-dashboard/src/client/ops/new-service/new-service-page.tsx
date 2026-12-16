import { useForm, useSelector } from "@tanstack/react-form";
import {
  Banner,
  Checkbox,
  ErrorSummary,
  Field,
  Fieldset,
  FormActions,
  RadioGroup,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { defaultCollisionContext } from "@shepherdjerred/ops-model/service-scaffold/collisions.ts";
import { safeBuildScaffoldPlan } from "@shepherdjerred/ops-model/service-scaffold/index.ts";
import {
  MAX_SERVICE_PORT,
  MIN_SERVICE_PORT,
  TAILNET_DOMAIN,
  type ServiceScaffoldKind,
  type ServiceScaffoldRuntime,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { useId, useMemo, useState } from "react";

import {
  DEFAULT_FORM_VALUES,
  KIND_OPTIONS,
  VISIBILITY_OPTIONS,
  buildScaffoldInput,
  collectSummaryItems,
  databaseOptionsForSpec,
  firstInvalidFieldId,
  runtimeOptionsForKind,
  validateHostField,
  validateNameField,
  validatePortField,
} from "./form-helpers.ts";
import { ScaffoldPreview } from "./scaffold-preview.tsx";
import { PageHeading } from "#client/ops/ops-ui.tsx";
import { HubBackLink } from "#client/back-link.tsx";
import "./new-service-page.css";

function portHintForText(portText: string): string {
  const numeric = /^\d+$/u.test(portText.trim())
    ? Number(portText.trim())
    : undefined;
  if (
    numeric !== undefined &&
    numeric >= MIN_SERVICE_PORT &&
    numeric <= MAX_SERVICE_PORT
  ) {
    return `In-image smoke port: ${String(numeric + 10_000)}.`;
  }
  return `Integer ${String(MIN_SERVICE_PORT)}–${String(MAX_SERVICE_PORT)} (smoke binds port + 10000).`;
}

export function NewServicePage(): React.JSX.Element {
  const headingId = useId();
  const [submitted, setSubmitted] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const collisionContext = useMemo(() => defaultCollisionContext(), []);

  const form = useForm({
    defaultValues: DEFAULT_FORM_VALUES,
    onSubmit: ({ value }) => {
      setSubmitted(true);
      const firstId = firstInvalidFieldId(value);
      if (firstId !== undefined) {
        const element = globalThis.document.querySelector(`#${firstId}`);
        if (element instanceof HTMLElement) element.focus();
        setAnnouncement(
          "Fix the highlighted validation errors before running the scaffold command.",
        );
        return;
      }
      setAnnouncement(
        `Scaffold plan ready for ${value.name.trim()}. Copy the command to run in your worktree.`,
      );
    },
  });

  const values = useSelector(form.store, (state) => state.values);
  const preview = useMemo(
    () => safeBuildScaffoldPlan(buildScaffoldInput(values), collisionContext),
    [collisionContext, values],
  );
  const summaryItems = useMemo(
    () => (submitted ? collectSummaryItems(values) : []),
    [submitted, values],
  );

  const runtimeOptions = runtimeOptionsForKind(values.kind);
  const databaseOptions = databaseOptionsForSpec(values.kind, values.runtime);
  const showPort = values.kind !== "module";
  const showHost = values.kind === "console" || values.kind === "web";

  const handleKindChange = (nextKind: ServiceScaffoldKind): void => {
    form.setFieldValue("kind", nextKind);
    if (nextKind === "module") {
      form.setFieldValue("runtime", "bun");
      form.setFieldValue("database", "none");
      return;
    }
    if (nextKind === "console") {
      form.setFieldValue(
        "database",
        values.runtime === "bun" ? "postgres" : "none",
      );
    }
  };

  const handleRuntimeChange = (nextRuntime: ServiceScaffoldRuntime): void => {
    form.setFieldValue("runtime", nextRuntime);
    if (values.kind === "console") {
      form.setFieldValue(
        "database",
        nextRuntime === "bun" ? "postgres" : "none",
      );
    }
  };

  return (
    <main id="main" className="platform-page">
      <title>New service · Hub</title>
      <PageHeading
        lead={<HubBackLink to="/services" label="Services" />}
        title="New service"
      />
      <p className="lede" id={headingId}>
        Configure a Hub module or hosted first-party service, check catalog and
        port collisions live, and copy the exact{" "}
        <code>toolkit service new</code> command to run in your worktree.
      </p>

      <div className="service-scaffold-layout">
        <form
          className="service-scaffold-form"
          aria-labelledby={headingId}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <ErrorSummary errors={summaryItems} />

          <Fieldset legend="Service type & runtime">
            <RadioGroup
              label="Service kind"
              name="kind"
              value={values.kind}
              options={KIND_OPTIONS}
              onValueChange={(next) => {
                if (
                  next === "module" ||
                  next === "console" ||
                  next === "web" ||
                  next === "worker"
                ) {
                  handleKindChange(next);
                }
              }}
            />
            <RadioGroup
              label="Runtime"
              name="runtime"
              value={values.runtime}
              options={runtimeOptions}
              onValueChange={(next) => {
                if (next === "bun" || next === "rust") {
                  handleRuntimeChange(next);
                }
              }}
            />
          </Fieldset>

          <Fieldset legend="Identity & networking">
            <form.Field
              name="name"
              validators={{
                onBlur: ({ value }) => validateNameField(value),
              }}
            >
              {(field) => {
                const showError = field.state.meta.isTouched || submitted;
                const errorText = showError
                  ? validateNameField(field.state.value)
                  : undefined;
                return (
                  <Field
                    id="new-service-name"
                    label="Service name"
                    hint="Kebab-case identifier for the package, image, chart, and namespace."
                    error={errorText}
                  >
                    {(control) => (
                      <input
                        {...control}
                        type="text"
                        name="name"
                        required
                        pattern="^[a-z][a-z0-9-]*$"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        enterKeyHint="next"
                        value={field.state.value}
                        onBlur={() => {
                          field.handleBlur();
                          const err = validateNameField(field.state.value);
                          if (err !== undefined) {
                            setAnnouncement(`Service name: ${err}`);
                          }
                        }}
                        onChange={(event) => {
                          const next = event.currentTarget.value;
                          const prevName = field.state.value;
                          field.handleChange(next);
                          if (values.host === prevName) {
                            form.setFieldValue("host", next);
                          }
                        }}
                      />
                    )}
                  </Field>
                );
              }}
            </form.Field>

            <form.Field name="title">
              {(field) => (
                <Field
                  id="new-service-title"
                  label="Display title (optional)"
                  hint="Defaults to sentence case of the service name."
                >
                  {(control) => (
                    <input
                      {...control}
                      type="text"
                      name="title"
                      enterKeyHint="next"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => {
                        field.handleChange(event.currentTarget.value);
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>

            {showPort ? (
              <form.Field
                name="portText"
                validators={{
                  onBlur: ({ value }) => validatePortField(value, values.kind),
                }}
              >
                {(field) => {
                  const showError = field.state.meta.isTouched || submitted;
                  const errorText = showError
                    ? validatePortField(field.state.value, values.kind)
                    : undefined;
                  return (
                    <Field
                      id="new-service-port"
                      label="Listening port"
                      hint={portHintForText(field.state.value)}
                      error={errorText}
                    >
                      {(control) => (
                        <input
                          {...control}
                          type="text"
                          name="port"
                          inputMode="numeric"
                          pattern="^\d{4,5}$"
                          required
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          enterKeyHint={showHost ? "next" : "done"}
                          value={field.state.value}
                          onBlur={() => {
                            field.handleBlur();
                            const err = validatePortField(
                              field.state.value,
                              values.kind,
                            );
                            if (err !== undefined) {
                              setAnnouncement(`Listening port: ${err}`);
                            }
                          }}
                          onChange={(event) => {
                            field.handleChange(event.currentTarget.value);
                          }}
                        />
                      )}
                    </Field>
                  );
                }}
              </form.Field>
            ) : null}

            {showHost ? (
              <form.Field
                name="host"
                validators={{
                  onBlur: ({ value }) => validateHostField(value, values.kind),
                }}
              >
                {(field) => {
                  const showError = field.state.meta.isTouched || submitted;
                  const errorText = showError
                    ? validateHostField(field.state.value, values.kind)
                    : undefined;
                  const hostLabel = field.state.value.trim() || "<host>";
                  return (
                    <Field
                      id="new-service-host"
                      label="Tailnet host label"
                      hint={`Served at https://${hostLabel}.${TAILNET_DOMAIN}`}
                      error={errorText}
                    >
                      {(control) => (
                        <input
                          {...control}
                          type="text"
                          name="host"
                          required
                          pattern="^[a-z][a-z0-9-]*$"
                          autoCorrect="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          enterKeyHint="done"
                          value={field.state.value}
                          onBlur={() => {
                            field.handleBlur();
                            const err = validateHostField(
                              field.state.value,
                              values.kind,
                            );
                            if (err !== undefined) {
                              setAnnouncement(`Tailnet host label: ${err}`);
                            }
                          }}
                          onChange={(event) => {
                            field.handleChange(event.currentTarget.value);
                          }}
                        />
                      )}
                    </Field>
                  );
                }}
              </form.Field>
            ) : null}
          </Fieldset>

          {values.kind === "module" ? null : (
            <Fieldset legend="Platform defaults & storage">
              <RadioGroup
                label="Database"
                name="database"
                value={values.database}
                options={databaseOptions}
                onValueChange={(next) => {
                  if (next === "postgres" || next === "none") {
                    form.setFieldValue("database", next);
                  }
                }}
              />
              <RadioGroup
                label="Docker Hub visibility"
                name="visibility"
                value={values.visibility}
                options={VISIBILITY_OPTIONS}
                onValueChange={(next) => {
                  if (next === "private" || next === "public") {
                    form.setFieldValue("visibility", next);
                  }
                }}
              />
              <div className="service-scaffold-checks">
                <Checkbox
                  label="Feature flags"
                  hint="Registers <name>/prod in Flags"
                  checked={values.flags}
                  onCheckedChange={(checked) => {
                    form.setFieldValue("flags", checked);
                  }}
                />
                <Checkbox
                  label="Error reporting"
                  hint="Seeds project in Errors"
                  checked={values.errors}
                  onCheckedChange={(checked) => {
                    form.setFieldValue("errors", checked);
                  }}
                />
                <Checkbox
                  label="OpenTelemetry"
                  hint="Exports OTLP traces to alloy-gateway"
                  checked={values.otel}
                  onCheckedChange={(checked) => {
                    form.setFieldValue("otel", checked);
                  }}
                />
              </div>
            </Fieldset>
          )}

          <FormActions submit="Validate & preview command" />

          <div className="ui-sr-only" role="status" aria-live="polite">
            {announcement}
          </div>
        </form>

        <div>
          {preview.ok ? (
            <ScaffoldPreview plan={preview.plan} />
          ) : (
            <Section title="Plan preview">
              <State kind="empty">
                Complete the required fields to preview generated files and
                commands.
              </State>
              {preview.issues.map((issue) => (
                <Banner
                  key={`${issue.field}-${issue.message}`}
                  severity="warning"
                  label={issue.field}
                >
                  {issue.message}
                </Banner>
              ))}
            </Section>
          )}
        </div>
      </div>
    </main>
  );
}
