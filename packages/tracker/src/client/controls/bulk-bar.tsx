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
  Zap,
} from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import { deleteIssues } from "#client/data/mutations.ts";
import {
  BulkBar,
  Button,
  Dialog,
  DialogClose,
  Select,
} from "@shepherdjerred/console-ui";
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
    <Button
      id={id}
      aria-haspopup="dialog"
      disabled={disabled}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={(event) => {
        open(event.currentTarget);
      }}
    >
      {icon}
      {text}
    </Button>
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
    </>
  );
}

/** The edits that apply to every selected issue at once, each with one Undo. */
function BulkActions({
  bootstrap,
  teamKey,
  identifiers,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  identifiers: readonly string[];
}) {
  const team = bootstrap.teams.find(({ key }) => key === teamKey);
  const disabled = !bootstrap.writesEnabled;
  const count = String(identifiers.length);
  return (
    // One row that scrolls sideways on a phone rather than stacking.
    <div className="bulk-actions">
      <Select
        id="bulk-state"
        label={`Set status of ${count} issues`}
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
      <Select
        id="bulk-priority"
        label={`Set priority of ${count} issues`}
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
      <BulkSizing identifiers={identifiers} disabled={disabled} />
      <SearchButton
        id="bulk-assignee"
        icon={<UserRound aria-hidden="true" />}
        text="Assignee"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("assignee", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-labels"
        icon={<Tag aria-hidden="true" />}
        text="Labels"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("labels", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-project"
        icon={<Folder aria-hidden="true" />}
        text="Project"
        disabled={disabled}
        open={(anchor) => {
          pickProperty("project", identifiers, anchor);
        }}
      />
      <SearchButton
        id="bulk-due"
        icon={<CalendarClock aria-hidden="true" />}
        text="Due date"
        disabled={disabled}
        prefetch={duePanel.prefetch}
        open={(anchor) => {
          pickDue(identifiers, anchor);
        }}
      />
      <Button
        disabled={disabled}
        onClick={() => {
          toggleArchived(identifiers);
        }}
      >
        <Archive aria-hidden="true" />
        Archive
      </Button>
      <Button
        variant="danger"
        disabled={disabled}
        onClick={() => {
          confirmDelete(identifiers);
        }}
      >
        <Trash2 aria-hidden="true" />
        Delete
      </Button>
    </div>
  );
}

/**
 * console-ui's `BulkBar` for the selected issues: how many are picked and
 * the edits that apply to all of them at once. It sits at the foot of the
 * view, below the list or board it acts on.
 */
export function IssueBulkBar({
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
  return (
    <BulkBar
      label="Selected issues"
      count={identifiers.length}
      onClear={() => {
        selectionStore.update(scope, () => emptySelection);
      }}
      actions={
        identifiers.length === 0 ? undefined : (
          <BulkActions
            bootstrap={bootstrap}
            teamKey={teamKey}
            identifiers={identifiers}
          />
        )
      }
    />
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

/** The page-level controls: the searchable pickers and the delete dialog. */
export function ControlsLayer({
  bootstrap,
  scope,
}: {
  bootstrap: BootstrapData;
  scope: string;
}) {
  return (
    <>
      <SearchPickerHost bootstrap={bootstrap} />
      <DuePickerHost />
      <DeleteConfirm scope={scope} />
    </>
  );
}
