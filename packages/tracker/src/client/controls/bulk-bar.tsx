import type { ReactNode } from "react";
import {
  Archive,
  CalendarClock,
  CircleDashed,
  Crosshair,
  Folder,
  Gauge,
  SignalHigh,
  Tag,
  Trash2,
  UserRound,
  X,
  Zap,
} from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import { deleteIssues } from "#client/data/mutations.ts";
import { Button, Dialog, DialogClose } from "@shepherdjerred/console-ui";
import { Select } from "@shepherdjerred/console-ui";
import { SearchPickerHost } from "./search-picker.tsx";
import { DuePickerHost, duePanel } from "#client/due/due-picker.tsx";
import {
  applyChange,
  cancelDelete,
  confirmDelete,
  pickDue,
  pickProperty,
  toggleArchived,
  useDeleteRequest,
} from "./issue-actions.ts";
import {
  effortOptions,
  impactOptions,
  parseEffort,
  parseImpact,
  parseUrgency,
  priorityOptions,
  stateOptions,
  teamStates,
  urgencyOptions,
} from "./property-options.tsx";
import {
  emptySelection,
  selectedInOrder,
  selectionStore,
  useSelection,
} from "./selection.ts";

function SearchButton({
  id,
  icon,
  text,
  open,
  disabled,
  prefetch,
}: {
  id: string;
  icon: ReactNode;
  text: string;
  open: (anchor: HTMLElement) => void;
  /** Fetch what opening needs as the pointer or focus arrives. */
  prefetch?: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      id={id}
      className="bulk-action"
      aria-haspopup="dialog"
      disabled={disabled}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={(event) => {
        open(event.currentTarget);
      }}
    >
      {icon}
      <span>{text}</span>
    </button>
  );
}

function BulkSizing({
  identifiers,
  disabled,
}: {
  identifiers: readonly string[];
  disabled: boolean;
}) {
  const count = String(identifiers.length);
  return (
    <>
      <span className="bulk-pick">
        <Select
          id="bulk-urgency"
          label={`Set urgency of ${count} issues`}
          action={{ label: "Urgency", icon: Zap }}
          value=""
          disabled={disabled}
          options={urgencyOptions}
          onValueChange={(value) => {
            applyChange(identifiers, {
              kind: "urgency",
              urgency: parseUrgency(value),
            });
          }}
        />
      </span>
      <span className="bulk-pick">
        <Select
          id="bulk-impact"
          label={`Set impact of ${count} issues`}
          action={{ label: "Impact", icon: Crosshair }}
          value=""
          disabled={disabled}
          options={impactOptions}
          onValueChange={(value) => {
            applyChange(identifiers, {
              kind: "impact",
              impact: parseImpact(value),
            });
          }}
        />
      </span>
      <span className="bulk-pick">
        <Select
          id="bulk-effort"
          label={`Set effort of ${count} issues`}
          action={{ label: "Effort", icon: Gauge }}
          value=""
          disabled={disabled}
          options={effortOptions}
          onValueChange={(value) => {
            applyChange(identifiers, {
              kind: "effort",
              effort: parseEffort(value),
            });
          }}
        />
      </span>
    </>
  );
}

/**
 * The floating bar a selection brings up: how many issues are picked and the
 * edits that apply to all of them at once, each with one Undo.
 */
export function BulkBar({
  bootstrap,
  teamKey,
  scope,
  loaded,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  scope: string;
  /** The identifiers the list has loaded; picks outside it are ignored. */
  loaded: readonly string[];
}) {
  const selection = useSelection(scope);
  const identifiers = selectedInOrder(selection, loaded);
  if (identifiers.length === 0) {
    return null;
  }
  const team = bootstrap.teams.find(({ key }) => key === teamKey);
  const disabled = !bootstrap.writesEnabled;
  const clear = () => {
    selectionStore.update(scope, () => emptySelection);
  };
  return (
    <section
      className="bulk-bar"
      aria-label="Selected issues"
      data-toasts-above=""
    >
      <span className="bulk-count">
        <strong>{identifiers.length}</strong> selected
      </span>
      <span className="bulk-pick">
        <Select
          id="bulk-state"
          label={`Set status of ${String(identifiers.length)} issues`}
          action={{ label: "Status", icon: CircleDashed }}
          value=""
          disabled={disabled}
          options={stateOptions(
            team === undefined ? [] : teamStates(bootstrap, team.id),
          )}
          onValueChange={(stateName) => {
            applyChange(identifiers, { kind: "state", stateName });
          }}
        />
      </span>
      <span className="bulk-pick">
        <Select
          id="bulk-priority"
          label={`Set priority of ${String(identifiers.length)} issues`}
          action={{ label: "Priority", icon: SignalHigh }}
          value=""
          disabled={disabled}
          options={priorityOptions}
          onValueChange={(priority) => {
            applyChange(identifiers, {
              kind: "priority",
              priority: Number(priority),
            });
          }}
        />
      </span>
      <BulkSizing identifiers={identifiers} disabled={disabled} />
      <SearchButton
        id="bulk-assignee"
        icon={<UserRound size={14} aria-hidden="true" />}
        text="Assignee"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("assignee", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-labels"
        icon={<Tag size={14} aria-hidden="true" />}
        text="Labels"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("labels", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-project"
        icon={<Folder size={14} aria-hidden="true" />}
        text="Project"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("project", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-due"
        icon={<CalendarClock size={14} aria-hidden="true" />}
        text="Due date"
        disabled={disabled}
        prefetch={duePanel.prefetch}
        open={(anchor) => {
          pickDue(identifiers, anchor);
        }}
      />
      <button
        type="button"
        className="bulk-action"
        disabled={disabled}
        onClick={() => {
          toggleArchived(identifiers);
        }}
      >
        <Archive size={14} aria-hidden="true" />
        <span>Archive</span>
      </button>
      <button
        type="button"
        className="bulk-action bulk-danger"
        disabled={disabled}
        onClick={() => {
          confirmDelete(identifiers);
        }}
      >
        <Trash2 size={14} aria-hidden="true" />
        <span>Delete</span>
      </button>
      <button
        type="button"
        className="icon-button bulk-clear"
        aria-label={`Clear ${String(identifiers.length)} selected`}
        title="Clear selection (Esc)"
        onClick={clear}
      >
        <X size={16} />
        <span className="bulk-clear-count" aria-hidden="true">
          {identifiers.length}
        </span>
      </button>
    </section>
  );
}

/** Asks before deleting; one Undo then brings every issue back. */
export function DeleteConfirm({ scope }: { scope: string }) {
  const request = useDeleteRequest();
  const count = request?.length ?? 0;
  const what =
    count === 1 ? (request?.[0] ?? "this issue") : `${String(count)} issues`;
  return (
    <Dialog
      title={count === 1 ? "Delete this issue?" : `Delete ${what}?`}
      size="sm"
      open={request !== undefined}
      onOpenChange={(next) => {
        if (!next) {
          cancelDelete();
        }
      }}
      description={`${
        count === 1
          ? "The issue and its comments"
          : "The issues and their comments"
      } will be removed. Their audit history and attachments remain available.`}
      actions={
        <>
          <DialogClose render={<Button />}>Cancel</DialogClose>
          <Button
            variant="danger"
            onClick={() => {
              if (request !== undefined) {
                deleteIssues(request);
                selectionStore.update(scope, () => emptySelection);
              }
              cancelDelete();
            }}
          >
            Delete {what}
          </Button>
        </>
      }
    />
  );
}

/** The page-level controls: the searchable picker, bulk bar and delete dialog. */
export function ControlsLayer({
  bootstrap,
  teamKey,
  scope,
  loaded,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  scope: string;
  loaded: readonly string[];
}) {
  return (
    <>
      <SearchPickerHost bootstrap={bootstrap} />
      <DuePickerHost />
      {scope !== "" && (
        <BulkBar
          bootstrap={bootstrap}
          teamKey={teamKey}
          scope={scope}
          loaded={loaded}
        />
      )}
      <DeleteConfirm scope={scope} />
    </>
  );
}
