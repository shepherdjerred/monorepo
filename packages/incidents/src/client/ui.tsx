/**
 * Small pieces every incident page shares. Colour always comes with a word
 * (`StatusGlyph` keeps its label), so severity and state never rely on hue.
 */
import {
  BackLink,
  Banner,
  Button,
  Chip,
  Dialog,
  DialogClose,
  Field,
  HeaderBar,
  StatusDot,
  StatusGlyph,
  Textarea,
} from "@shepherdjerred/console-ui";
import type { LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { routerHrefLink } from "@shepherdjerred/console-client";
import type {
  ActorInput,
  Command,
  IncidentKind,
  IncidentSeverity,
  IncidentStatus,
  IncidentSummary,
  IncidentSystem,
} from "#shared/contract.ts";
import { IncidentsApiError } from "#client/api.ts";
import {
  actorLabel,
  describeCommand,
  SEVERITY_LABEL,
  SEVERITY_TONE,
  STATUS_LABEL,
  statusTone,
  systemLabel,
} from "#client/format.ts";
import { describeFrame, type StreamSnapshot } from "#client/live.ts";
import { INCIDENTS_BASE_PATH } from "#client/paths.ts";

export function SeverityGlyph({
  severity,
}: {
  readonly severity: IncidentSeverity;
}): React.JSX.Element {
  return (
    <StatusGlyph
      severity={SEVERITY_TONE[severity]}
      label={SEVERITY_LABEL[severity]}
    />
  );
}

export function StatusBadge({
  status,
}: {
  readonly status: IncidentStatus;
}): React.JSX.Element {
  return (
    <StatusGlyph severity={statusTone(status)} label={STATUS_LABEL[status]} />
  );
}

export function CommandState({
  command,
  kind,
  nowMs,
  withDetail = false,
}: {
  readonly command: Command;
  readonly kind: IncidentKind;
  readonly nowMs: number;
  readonly withDetail?: boolean;
}): React.JSX.Element {
  const view = describeCommand(command, nowMs, kind);
  return (
    <>
      <StatusGlyph severity={view.tone} label={view.label} />
      {withDetail && view.detail !== null ? (
        <>
          {" "}
          <span className="ui-muted">{view.detail}</span>
        </>
      ) : null}
    </>
  );
}

/** The severity, status, systems and command cells every incident row shares. */
export function IncidentStateCells({
  incident,
  nowMs,
}: {
  readonly incident: IncidentSummary;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <>
      <td data-label="Severity">
        <SeverityGlyph severity={incident.severity} />
      </td>
      <td data-label="Status">
        <StatusBadge status={incident.status} />
      </td>
      <td data-label="Systems">
        <SystemList systems={incident.systems} />
      </td>
      <td data-label="Command" data-wrap>
        <CommandState
          command={incident.command}
          kind={incident.kind}
          nowMs={nowMs}
        />
      </td>
    </>
  );
}

/** The scrolling, phone-stacking incident table with its five shared columns. */
export function IncidentTableFrame({
  caption,
  trailingHead,
  children,
}: {
  readonly caption: string;
  /** Header cells after the shared Incident, Severity, Status, Systems, Command. */
  readonly trailingHead: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="ui-table-scroll"
      role="region"
      aria-label={caption}
      tabIndex={0}
    >
      <table className="ui-table" data-stack aria-label={caption}>
        <thead>
          <tr>
            <th scope="col">Incident</th>
            <th scope="col">Severity</th>
            <th scope="col">Status</th>
            <th scope="col">Systems</th>
            <th scope="col">Command</th>
            {trailingHead}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}

export function SystemList({
  systems,
}: {
  readonly systems: readonly IncidentSystem[];
}): React.JSX.Element {
  return (
    <span className="ui-chips">
      {systems.map((system) => (
        <Chip key={system}>{systemLabel(system)}</Chip>
      ))}
    </span>
  );
}

/**
 * The page's header bar: the title as its `<h1>`, optional route tabs, muted
 * meta, an optional back link before the title, and actions.
 */
export function IncidentsHeading({
  title,
  meta,
  tabs,
  lead,
  children,
}: {
  readonly title: string;
  readonly meta?: ReactNode;
  readonly tabs?: ReactNode;
  readonly lead?: ReactNode;
  readonly children?: ReactNode;
}): React.JSX.Element {
  return (
    <HeaderBar
      title={title}
      // Focus lands on the title after a navigation (Hub's router).
      titleId="main-heading"
      {...(meta === undefined ? {} : { meta })}
      {...(tabs === undefined ? {} : { tabs })}
      {...(lead === undefined ? {} : { lead })}
      {...(children === undefined ? {} : { actions: children })}
    />
  );
}

/** The arrow back to the incident list, for a heading's `lead`. */
export function IncidentsBackLink(): React.JSX.Element {
  return (
    <BackLink
      href={INCIDENTS_BASE_PATH}
      label="Incidents"
      renderLink={routerHrefLink}
    />
  );
}

/** Who the browser's commands are attributed to. */
export function ActingAs({
  viewer,
  actor,
}: {
  readonly viewer: ActorInput | null;
  readonly actor: ActorInput;
}): React.JSX.Element {
  return (
    <span className="ui-muted">
      Acting as <strong className="ui-strong">{actorLabel(actor)}</strong>
      {viewer === null ? " (no Tailscale identity on this request)" : null}
    </span>
  );
}

/**
 * The live indicator and the polite live region that announces stream
 * frames.
 */
export function LiveStatus({
  snapshot,
}: {
  readonly snapshot: StreamSnapshot;
}): React.JSX.Element {
  return (
    <>
      <StatusDot state={snapshot.connected ? "live" : "reconnecting"} />
      <span role="status" className="ui-sr-only">
        {snapshot.lastFrame === null
          ? ""
          : `Updated ${describeFrame(snapshot.lastFrame)}`}
      </span>
    </>
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof IncidentsApiError) {
    return error.conflict?.code === "stale-revision"
      ? `${error.conflict.incident.identifier} changed while you were working (now revision ${String(error.conflict.incident.revision)}). The latest version is loaded; check it and try again.`
      : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function Notice({
  tone,
  children,
}: {
  readonly tone: "error" | "warning" | "ok";
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Banner severity={tone} role="alert">
      {children}
    </Banner>
  );
}

export type ActionDialogProps = {
  /** Text of the button that opens the dialog. */
  readonly label: string;
  readonly icon?: LucideIcon;
  readonly variant?: "default" | "primary";
  readonly title: string;
  readonly description: string;
  readonly submitLabel: string;
  readonly noteLabel: string;
  readonly noteRequired: boolean;
  /** Extra fields rendered above the note; the first of them takes focus. */
  readonly children?: ReactNode;
  /** Resolve to close the dialog; throw to keep it open with the message. */
  readonly onSubmit: (form: FormData) => Promise<void>;
};

/**
 * A command that needs a reason (resolve, reopen, hand off, force) in the
 * shared modal `Dialog`: focus is contained, `Esc` closes, and focus returns
 * to the opening button. The form mounts only while the dialog is open, so
 * every opening starts empty.
 */
export function ActionDialog({
  label,
  icon,
  variant = "default",
  title,
  description,
  submitLabel,
  noteLabel,
  noteRequired,
  children,
  onSubmit,
}: ActionDialogProps): React.JSX.Element {
  const Icon = icon;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const formId = useId();
  const errorId = `${formId}-error`;

  const submit = async (form: HTMLFormElement) => {
    setPending(true);
    setError(null);
    try {
      await onSubmit(new FormData(form));
      setOpen(false);
    } catch (error_: unknown) {
      setError(errorMessage(error_));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Button
        variant={variant}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {Icon === undefined ? null : <Icon aria-hidden="true" />}
        {label}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={description}
        actions={
          <>
            <DialogClose render={<Button type="button" />}>Cancel</DialogClose>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={pending}
            >
              {pending ? "Working…" : submitLabel}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="inc-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(event.currentTarget);
          }}
        >
          {children}
          <Field label={noteRequired ? `${noteLabel} (required)` : noteLabel}>
            {(control) => (
              <Textarea
                {...control}
                name="note"
                required={noteRequired}
                rows={4}
                autoFocus={children === undefined}
                aria-describedby={error === null ? undefined : errorId}
              />
            )}
          </Field>
          {error === null ? null : (
            <p id={errorId} className="ui-field-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </Dialog>
    </>
  );
}

/** A trimmed form value, or undefined when blank. */
export function formText(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}
