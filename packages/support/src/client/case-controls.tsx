import { useState, type SubmitEvent } from "react";
import { Button, Chip, Dialog, Field, State } from "@shepherdjerred/console-ui";
import { CalendarClockIcon, Link2Icon, UserRoundPlusIcon } from "lucide-react";
import {
  KindSchema,
  PrioritySchema,
  StateSchema,
  TrackerIdSchema,
  type CaseDetail,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { KIND_LABELS, ReadableOptions } from "./case-form.tsx";
import { STATES, VIEWS, type CaseActions } from "./inbox-model.ts";
import { TrackerWorkDialog } from "./tracker-issue-editor.tsx";
import { LinkedTrackerCase } from "./tracker-followups.tsx";

const PRIORITY_LABELS = { low: "Low", normal: "Normal", high: "High" } as const;

function TrackerEditor({
  record,
  actions,
  close,
  createIssue,
}: {
  readonly record: CaseDetail;
  readonly actions: CaseActions;
  readonly close: () => void;
  readonly createIssue: () => void;
}): React.JSX.Element {
  const [invalid, setInvalid] = useState(false);
  function link(trackerId: string | null): void {
    actions.run({ action: "link", trackerId }, record.revision, close);
  }

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("trackerId");
    const result = TrackerIdSchema.safeParse(
      typeof value === "string" ? value.trim().toUpperCase() : value,
    );
    if (!result.success) {
      setInvalid(true);
      return;
    }
    link(result.data);
  }

  return (
    <form
      className="support-form"
      aria-label="Link by Tracker issue ID"
      onSubmit={submit}
    >
      <Field
        label="Tracker issue ID"
        hint="Enter the ID of an existing Tracker issue."
        error={invalid ? "Enter an issue ID such as AI-123." : undefined}
      >
        {(control) => (
          <input
            {...control}
            name="trackerId"
            defaultValue={record.suggestedTrackerId ?? record.trackerId ?? ""}
            required
            maxLength={27}
          />
        )}
      </Field>
      {actions.error !== undefined && (
        <State kind="error">{actions.error}</State>
      )}
      <div className="support-actions">
        <Button type="button" onClick={close}>
          Cancel
        </Button>
        {record.trackerId !== null && (
          <Button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              link(null);
            }}
          >
            Unlink
          </Button>
        )}
        {record.trackerId === null && (
          <Button type="button" disabled={actions.busy} onClick={createIssue}>
            Create Tracker issue
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={actions.busy}>
          Link issue
        </Button>
      </div>
    </form>
  );
}

function localValue(iso: string | null): string {
  if (iso === null) return "";
  const date = new Date(iso);
  return new Intl.DateTimeFormat("sv-SE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(date)
    .replace(" ", "T");
}

function FollowUpEditor({
  record,
  actions,
  close,
}: {
  readonly record: CaseDetail;
  readonly actions: CaseActions;
  readonly close: () => void;
}): React.JSX.Element {
  const [value, setValue] = useState(localValue(record.dueAt));
  return (
    <form
      className="support-form"
      onSubmit={(event) => {
        event.preventDefault();
        const date = new Date(value);
        if (Number.isFinite(date.getTime())) {
          actions.run(
            { action: "triage", fields: { dueAt: date.toISOString() } },
            record.revision,
            close,
          );
        }
      }}
    >
      <Field label="Follow-up time" hint="Uses your local time zone.">
        {(control) => (
          <input
            {...control}
            type="datetime-local"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
            }}
            required
          />
        )}
      </Field>
      {actions.error !== undefined && (
        <State kind="error">{actions.error}</State>
      )}
      <div className="support-actions">
        <Button type="button" onClick={close}>
          Cancel
        </Button>
        {record.dueAt !== null && (
          <Button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              actions.run(
                { action: "triage", fields: { dueAt: null } },
                record.revision,
                close,
              );
            }}
          >
            Clear follow-up
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={actions.busy}>
          Save follow-up
        </Button>
      </div>
    </form>
  );
}

export function CaseControls({
  record,
  actions,
  scope,
}: {
  readonly record: CaseDetail;
  readonly actions: CaseActions;
  readonly scope: string;
}): React.JSX.Element {
  const [editor, setEditor] = useState<
    "tracker" | "trackerCreate" | "followUp"
  >();
  const followUp =
    record.dueAt === null
      ? undefined
      : new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(record.dueAt));
  function editorOpener(next: typeof editor) {
    return () => {
      setEditor(next);
      actions.clearError();
    };
  }
  const close = editorOpener(undefined);
  return (
    <>
      <div className="support-controls">
        <Field label="Status" layout="inline">
          {(control) => (
            <select
              {...control}
              value={record.state}
              disabled={actions.busy}
              onChange={(event) => {
                actions.run(
                  {
                    action: "triage",
                    fields: { state: StateSchema.parse(event.target.value) },
                  },
                  record.revision,
                );
              }}
            >
              {STATES.map((state) => (
                <option key={state} value={state}>
                  {VIEWS[state].label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Type" layout="inline">
          {(control) => (
            <select
              {...control}
              value={record.kind}
              disabled={actions.busy}
              onChange={(event) => {
                actions.run(
                  {
                    action: "triage",
                    fields: { kind: KindSchema.parse(event.target.value) },
                  },
                  record.revision,
                );
              }}
            >
              <ReadableOptions
                values={KindSchema.options}
                labels={KIND_LABELS}
              />
            </select>
          )}
        </Field>
        <Field label="Priority" layout="inline">
          {(control) => (
            <select
              {...control}
              value={record.priority}
              disabled={actions.busy}
              onChange={(event) => {
                actions.run(
                  {
                    action: "triage",
                    fields: {
                      priority: PrioritySchema.parse(event.target.value),
                    },
                  },
                  record.revision,
                );
              }}
            >
              <ReadableOptions
                values={PrioritySchema.options}
                labels={PRIORITY_LABELS}
              />
            </select>
          )}
        </Field>
      </div>
      <div className="support-controls">
        <Button
          type="button"
          onClick={editorOpener("followUp")}
          disabled={actions.busy}
        >
          <CalendarClockIcon aria-hidden="true" />
          {followUp === undefined ? "Follow up" : `Follow up ${followUp}`}
        </Button>
        <Button
          type="button"
          onClick={editorOpener("tracker")}
          disabled={actions.busy}
        >
          <Link2Icon aria-hidden="true" />
          {record.trackerId === null
            ? "Link Tracker issue"
            : "Edit Tracker link"}
        </Button>
        <LinkedTrackerCase record={record} scope={scope} />
        {record.owner === null ? (
          <Button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              actions.run({ action: "claim" }, record.revision);
            }}
          >
            <UserRoundPlusIcon aria-hidden="true" /> Claim
          </Button>
        ) : (
          <Chip label="Owner" value={record.owner} />
        )}
      </div>
      <TrackerWorkDialog
        mode={editor === "followUp" ? undefined : editor}
        scope={scope}
        record={record}
        actions={actions}
        close={close}
        linkById={
          <TrackerEditor
            record={record}
            actions={actions}
            close={close}
            createIssue={editorOpener("trackerCreate")}
          />
        }
      />
      <Dialog
        title="Follow up"
        open={editor === "followUp"}
        closeDisabled={actions.busy}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        {editor === "followUp" && (
          <FollowUpEditor record={record} actions={actions} close={close} />
        )}
      </Dialog>
    </>
  );
}
