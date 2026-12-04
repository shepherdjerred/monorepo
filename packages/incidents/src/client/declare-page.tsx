import {
  Banner,
  Button,
  ButtonLink,
  Checkbox,
  DescriptionList,
  Field,
  Fieldset,
  FormActions,
  RadioGroup,
  Section,
  State,
  Textarea,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UsersRoundIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useNavigate } from "@tanstack/react-router";
import {
  INCIDENT_SYSTEMS,
  IncidentKindSchema,
  IncidentSeveritySchema,
  IncidentSystemSchema,
  type ActorInput,
  type DeclareIncidentInput,
  type DuplicateIncident,
  type IncidentKind,
} from "#shared/contract.ts";
import {
  actingActor,
  incidentsKeys,
  IncidentsApiError,
  runIncidentMutation,
  viewerQuery,
} from "#client/api.ts";
import {
  IncidentLoadError,
  IncidentRefreshWarning,
} from "#client/data-status.tsx";
import {
  KIND_LABEL,
  SEVERITY_HINT,
  SEVERITY_LABEL,
  systemLabel,
} from "#client/format.ts";
import { useNow } from "#client/live.ts";
import { incidentPath } from "#client/paths.ts";
import {
  ActingAs,
  CommandState,
  errorMessage,
  formText,
  IncidentsBackLink,
  IncidentsHeading,
  Notice,
  SeverityGlyph,
  StatusBadge,
  SystemList,
} from "#client/ui.tsx";
import "./incidents.css";

/** `datetime-local` gives wall-clock time in the browser's zone; the wire wants an instant. */
function instant(form: FormData, name: string): string | undefined {
  const value = formText(form, name);
  return value === undefined ? undefined : new Date(value).toISOString();
}

/** The declare input a submitted form describes. */
export function declareInput(
  form: FormData,
  actor: ActorInput,
): DeclareIncidentInput {
  const kind = IncidentKindSchema.parse(form.get("kind"));
  const summary = formText(form, "summary");
  const impact = formText(form, "impact");
  const scheduledStart = instant(form, "scheduledStart");
  const scheduledEnd = instant(form, "scheduledEnd");
  return {
    actor,
    kind,
    title: formText(form, "title") ?? "",
    severity: IncidentSeveritySchema.parse(form.get("severity")),
    systems: form
      .getAll("systems")
      .map((value) => IncidentSystemSchema.parse(value)),
    components: (formText(form, "components") ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
    exitCondition: formText(form, "exitCondition") ?? "",
    takeCommand: form.get("takeCommand") === "on",
    ...(summary === undefined ? {} : { summary }),
    ...(impact === undefined ? {} : { impact }),
    ...(kind === "maintenance" && scheduledStart !== undefined
      ? { scheduledStart }
      : {}),
    ...(kind === "maintenance" && scheduledEnd !== undefined
      ? { scheduledEnd }
      : {}),
  };
}

/** The open incident a declaration collided with, and the way to join it. */
export function DuplicateNotice({
  duplicate,
  nowMs,
  pending,
  onJoin,
}: {
  readonly duplicate: DuplicateIncident;
  readonly nowMs: number;
  readonly pending: boolean;
  readonly onJoin: () => void;
}): React.JSX.Element {
  const { existing } = duplicate;
  // The form is submitted from its bottom; move focus and view to the answer
  // once, when the notice mounts (a stable ref runs only then).
  const revealOnMount = useCallback((heading: HTMLHeadingElement | null) => {
    heading?.focus();
    heading?.scrollIntoView({ block: "center" });
  }, []);
  return (
    <>
      <Banner
        severity="warning"
        role="alert"
        actions={
          <>
            <Button variant="primary" disabled={pending} onClick={onJoin}>
              <UsersRoundIcon aria-hidden="true" />
              Join it instead
            </Button>
            <ButtonLink
              render={<RouterLink href={incidentPath(existing.number)} />}
            >
              Open {existing.identifier}
            </ButtonLink>
          </>
        }
      >
        <h2 className="ui-strong" tabIndex={-1} ref={revealOnMount}>
          {existing.identifier} already covers{" "}
          {duplicate.systems.map((system) => systemLabel(system)).join(", ")}
        </h2>
        <RouterLink href={incidentPath(existing.number)}>
          {existing.title}
        </RouterLink>
        <br />
        One open incident holds each system, so agents coordinate on a single
        owner. Join it as affected instead of declaring another.
      </Banner>
      <Section title="Existing incident">
        <DescriptionList
          items={[
            {
              label: "Severity",
              value: <SeverityGlyph severity={existing.severity} />,
            },
            {
              label: "Status",
              value: <StatusBadge status={existing.status} />,
            },
            {
              label: "Systems",
              value: <SystemList systems={existing.systems} />,
            },
            {
              label: "Command",
              value: (
                <CommandState
                  command={existing.command}
                  kind={existing.kind}
                  nowMs={nowMs}
                />
              ),
            },
          ]}
        />
      </Section>
    </>
  );
}

function TextField({
  name,
  label,
  hint,
  multiline = false,
  required = false,
  ...rest
}: {
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly multiline?: boolean;
  readonly required?: boolean;
  readonly type?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
}): React.JSX.Element {
  return (
    <Field
      label={required ? `${label} (required)` : label}
      {...(hint === undefined ? {} : { hint })}
    >
      {(control) =>
        multiline ? (
          <Textarea
            {...control}
            {...rest}
            name={name}
            required={required}
            rows={3}
          />
        ) : (
          <input {...control} {...rest} name={name} required={required} />
        )
      }
    </Field>
  );
}

function DeclareIncidentForm({
  viewer,
}: {
  readonly viewer: ActorInput | null;
}): React.JSX.Element {
  const actor = actingActor(viewer);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const nowMs = useNow();
  const [kind, setKind] = useState<IncidentKind>("incident");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<DuplicateIncident | null>(null);

  const declare = async (form: HTMLFormElement) => {
    if (new FormData(form).getAll("systems").length === 0) {
      setError("Choose at least one affected system.");
      form.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
      return;
    }
    setPending(true);
    setError(null);
    setDuplicate(null);
    try {
      const created = await runIncidentMutation(
        queryClient,
        "declare",
        declareInput(new FormData(form), actor),
      );
      await queryClient.invalidateQueries({ queryKey: incidentsKeys.all });
      void navigate({ href: incidentPath(created.number) });
    } catch (error_: unknown) {
      if (
        error_ instanceof IncidentsApiError &&
        error_.conflict?.code === "duplicate-incident"
      )
        setDuplicate(error_.conflict);
      else setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  const join = async (existing: DuplicateIncident["existing"]) => {
    setPending(true);
    try {
      await runIncidentMutation(queryClient, "join", {
        actor,
        ref: existing.identifier,
      });
      await queryClient.invalidateQueries({ queryKey: incidentsKeys.all });
      void navigate({ href: incidentPath(existing.number) });
    } catch (error_: unknown) {
      setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {duplicate === null ? null : (
        <DuplicateNotice
          duplicate={duplicate}
          nowMs={nowMs}
          pending={pending}
          onJoin={() => void join(duplicate.existing)}
        />
      )}
      {error === null ? null : <Notice tone="error">{error}</Notice>}
      <form
        className="inc-form"
        aria-label="Declare incident"
        onSubmit={(event) => {
          event.preventDefault();
          void declare(event.currentTarget);
        }}
      >
        <div className="inc-fields inc-declare">
          <Fieldset legend="Kind">
            <RadioGroup
              label="Kind"
              name="kind"
              value={kind}
              onValueChange={(value) => {
                const next = IncidentKindSchema.safeParse(value);
                if (next.success) setKind(next.data);
              }}
              options={IncidentKindSchema.options.map((option) => ({
                value: option,
                label: KIND_LABEL[option],
                hint:
                  option === "incident"
                    ? "something shared is broken"
                    : "planned work",
              }))}
            />
          </Fieldset>
          <TextField
            name="title"
            label="Title"
            required
            minLength={3}
            maxLength={200}
          />
          <Fieldset legend="Severity">
            <RadioGroup
              label="Severity"
              name="severity"
              defaultValue="sev2"
              options={IncidentSeveritySchema.options.map((option) => ({
                value: option,
                label: (
                  <strong className="ui-strong">
                    {SEVERITY_LABEL[option]}
                  </strong>
                ),
                hint: SEVERITY_HINT[option],
              }))}
            />
          </Fieldset>
          <Fieldset
            legend="Systems (required)"
            hint="One open incident holds each system; pick every one that is broken."
          >
            <div className="inc-choice-grid">
              {INCIDENT_SYSTEMS.map((system) => (
                <Checkbox
                  key={system}
                  name="systems"
                  value={system}
                  label={systemLabel(system)}
                />
              ))}
            </div>
          </Fieldset>
          <TextField
            name="components"
            label="Components"
            hint="Comma-separated workloads, for example temporal-workers, delivery-api."
          />
          <TextField
            name="summary"
            label="What is happening"
            multiline
            maxLength={20_000}
          />
          <TextField name="impact" label="Impact" multiline maxLength={5000} />
          <TextField
            name="exitCondition"
            label="Exit condition"
            hint="The observable state that ends this record."
            multiline
            required
            minLength={3}
            maxLength={5000}
          />
          {kind === "maintenance" ? (
            <Fieldset legend="Window (your local time)">
              <div className="inc-row">
                <TextField
                  name="scheduledStart"
                  label="Starts"
                  type="datetime-local"
                />
                <TextField
                  name="scheduledEnd"
                  label="Ends"
                  type="datetime-local"
                />
              </div>
            </Fieldset>
          ) : null}
          <Checkbox
            name="takeCommand"
            value="on"
            label="Take command now (I am handling it)"
          />
        </div>
        <FormActions
          submit={`Declare ${kind === "incident" ? "incident" : "maintenance"}`}
          pending={pending}
          pendingLabel="Declaring…"
        />
      </form>
    </>
  );
}

export function DeclareIncidentPage(): React.JSX.Element {
  const query = useQuery(viewerQuery());
  const viewer = Loaded.fromQueryOutcome(query);
  return (
    <main>
      <title>Declare incident · Hub</title>
      <LoadingBlock
        values={{ viewer }}
        fallback={
          <>
            <IncidentsHeading
              title="Declare incident"
              lead={<IncidentsBackLink />}
            />
            <State kind="loading">Verifying incident access…</State>
          </>
        }
        renderError={(errors) => (
          <>
            <IncidentsHeading
              title="Declare incident"
              lead={<IncidentsBackLink />}
            />
            <IncidentLoadError
              message={`Could not verify incident actions. ${Loaded.messageOf(errors[0].error)}`}
              fetching={viewer.fetching}
              retry={() => {
                void query.refetch();
              }}
            />
          </>
        )}
      >
        {({ viewer: currentViewer }, meta) => (
          <>
            <IncidentsHeading
              title="Declare incident"
              lead={<IncidentsBackLink />}
              meta={
                <ActingAs
                  viewer={currentViewer}
                  actor={actingActor(currentViewer)}
                />
              }
            />
            <IncidentRefreshWarning errors={meta.errors} />
            <DeclareIncidentForm
              key={currentViewer?.key ?? "anonymous"}
              viewer={currentViewer}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
