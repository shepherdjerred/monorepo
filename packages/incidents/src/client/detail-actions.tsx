/**
 * Status, update, link, and resolution commands. Revisioned commands send the
 * loaded record's `revision`; a stale one comes back as CONFLICT, the page
 * refetches, and the message says so.
 */
import {
  Button,
  Field,
  Fieldset,
  FormActions,
  Textarea,
  toast,
} from "@shepherdjerred/console-ui";
import { CheckCircle2Icon, LinkIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";
import {
  IncidentLinkKindSchema,
  type IncidentStatus,
} from "#shared/contract.ts";
import {
  commandActions,
  resolveVerb,
  STATUS_LABEL,
  statusMoves,
} from "#client/format.ts";
import { required, type ActionProps } from "#client/detail-command.tsx";
import { ActionDialog, errorMessage, formText } from "#client/ui.tsx";
import { draftKeyFor, useSessionDraft } from "#client/war-room.tsx";

export function StatusControl({
  incident,
  actor,
  run,
  report,
}: ActionProps): React.JSX.Element | null {
  const moves = statusMoves(incident.kind, incident.status);
  const [target, setTarget] = useState<IncidentStatus | "">("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  if (moves.length === 0) return null;
  const noteRequired = target === "canceled";

  const submit = async (status: IncidentStatus) => {
    setPending(true);
    report(null);
    try {
      await run("changeStatus", {
        actor,
        ref: incident.identifier,
        expectedRevision: incident.revision,
        status,
        ...(note.trim() === "" ? {} : { note: note.trim() }),
      });
      report({ tone: "ok", text: `Status is now ${STATUS_LABEL[status]}.` });
      setTarget("");
      setNote("");
    } catch (error: unknown) {
      report({ tone: "error", text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="inc-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (target !== "") void submit(target);
      }}
    >
      <div className="inc-fields">
        <Fieldset legend="Change status">
          <div className="inc-row">
            <Field label="New status">
              {(control) => (
                <select
                  {...control}
                  value={target}
                  required
                  onChange={(event) => {
                    const next = moves.find(
                      (move) => move === event.target.value,
                    );
                    setTarget(next ?? "");
                  }}
                >
                  <option value="">Choose…</option>
                  {moves.map((move) => (
                    <option key={move} value={move}>
                      {STATUS_LABEL[move]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <div className="inc-grow">
              <Field
                label={`Note${noteRequired ? " (required to cancel)" : " (optional)"}`}
              >
                {(control) => (
                  <input
                    {...control}
                    value={note}
                    required={noteRequired}
                    onChange={(event) => {
                      setNote(event.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
            <Button type="submit" disabled={pending}>
              Change status
            </Button>
          </div>
        </Fieldset>
      </div>
    </form>
  );
}

export function UpdateComposer({
  incident,
  actor,
  run,
  report,
}: ActionProps): React.JSX.Element {
  const [body, setBody, clearDraft] = useSessionDraft(
    draftKeyFor(incident.identifier),
  );
  const [pending, setPending] = useState(false);

  const submit = async (text: string) => {
    setPending(true);
    report(null);
    try {
      await run("postUpdate", {
        actor,
        ref: incident.identifier,
        expectedRevision: incident.revision,
        body: text,
      });
      clearDraft();
      report({ tone: "ok", text: "Update posted." });
      toast.notify(`Update posted to ${incident.identifier}`);
    } catch (error: unknown) {
      // The draft stays in state and sessionStorage, so a retry loses nothing.
      report({ tone: "error", text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="inc-form"
      onSubmit={(event) => {
        event.preventDefault();
        const text = body.trim();
        if (text !== "") void submit(text);
      }}
    >
      <div className="inc-fields">
        <Fieldset legend="Post an update">
          <Field label="Update for the timeline">
            {(control) => (
              <Textarea
                {...control}
                data-incident-update-composer=""
                rows={3}
                required
                placeholder="Share what changed, what was checked, or next steps… (⌘/Ctrl+Enter to post)"
                value={body}
                onChange={(event) => {
                  setBody(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (
                    !pending &&
                    (event.metaKey || event.ctrlKey) &&
                    event.key === "Enter"
                  ) {
                    const text = body.trim();
                    if (text !== "") {
                      event.preventDefault();
                      void submit(text);
                    }
                  }
                }}
              />
            )}
          </Field>
        </Fieldset>
      </div>
      <FormActions
        submit="Post update"
        pending={pending}
        pendingLabel="Posting…"
      />
    </form>
  );
}

const LINK_KINDS = IncidentLinkKindSchema.options;

export function AddLinkForm({
  incident,
  actor,
  run,
  report,
}: ActionProps): React.JSX.Element {
  const [pending, setPending] = useState(false);

  const submit = async (form: HTMLFormElement) => {
    const data = new FormData(form);
    const url = formText(data, "url");
    const title = formText(data, "title");
    setPending(true);
    report(null);
    try {
      await run("addLink", {
        actor,
        ref: incident.identifier,
        link: {
          kind: IncidentLinkKindSchema.parse(data.get("kind")),
          ref: required(data, "ref"),
          ...(url === undefined ? {} : { url }),
          ...(title === undefined ? {} : { title }),
        },
      });
      form.reset();
      report({ tone: "ok", text: "Link added." });
    } catch (error: unknown) {
      report({ tone: "error", text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="inc-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      <div className="inc-fields">
        <Fieldset legend="Add a link">
          <div className="inc-row">
            <Field label="Kind">
              {(control) => (
                <select {...control} name="kind" defaultValue="pr">
                  {LINK_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {kind}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Reference (required)">
              {(control) => (
                <input
                  {...control}
                  name="ref"
                  required
                  placeholder="5145, AI-123, FM-12"
                  autoComplete="off"
                  spellCheck={false}
                />
              )}
            </Field>
            <div className="inc-grow">
              <Field label="URL (optional)">
                {(control) => <input {...control} name="url" type="url" />}
              </Field>
            </div>
            <div className="inc-grow">
              <Field label="Title (optional)">
                {(control) => <input {...control} name="title" />}
              </Field>
            </div>
            <Button type="submit" disabled={pending}>
              <LinkIcon aria-hidden="true" />
              Add link
            </Button>
          </div>
        </Fieldset>
      </div>
    </form>
  );
}

export function ResolutionControls({
  incident,
  actor,
  nowMs,
  run,
  report,
}: ActionProps): React.JSX.Element | null {
  const actions = commandActions(incident, actor.key, nowMs);
  const ref = incident.identifier;
  const verb = resolveVerb(incident.kind);
  if (!actions.canResolve && !actions.canReopen) return null;
  return (
    <>
      {actions.canResolve ? (
        <ActionDialog
          label={verb}
          icon={CheckCircle2Icon}
          variant="primary"
          title={`${verb} ${ref}`}
          description={
            actions.isCommander
              ? `Record the evidence that the exit condition holds: ${incident.exitCondition}`
              : `You are not the commander, so this is recorded as forced. Exit condition: ${incident.exitCondition}`
          }
          submitLabel={verb}
          noteLabel="Resolution note (evidence)"
          noteRequired
          onSubmit={async (form) => {
            await run("resolve", {
              actor,
              ref,
              expectedRevision: incident.revision,
              note: required(form, "note"),
              force: !actions.isCommander,
            });
            report({
              tone: "ok",
              text: `${ref} is ${verb === "Resolve" ? "resolved" : "completed"}.`,
            });
          }}
        />
      ) : null}
      {actions.canReopen ? (
        <ActionDialog
          label="Reopen"
          icon={RotateCcwIcon}
          title={`Reopen ${ref}`}
          description="Reopening returns the record to work and re-checks that no other open incident holds its systems."
          submitLabel="Reopen"
          noteLabel="Why it is back"
          noteRequired
          onSubmit={async (form) => {
            await run("reopen", {
              actor,
              ref,
              expectedRevision: incident.revision,
              note: required(form, "note"),
            });
            report({ tone: "ok", text: `${ref} reopened.` });
          }}
        />
      ) : null}
    </>
  );
}
