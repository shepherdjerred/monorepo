import type {
  FillChoice,
  PermissionTask,
} from "@shepherdjerred/iris-protocol/permissions";
import { ApprovalDetailsView } from "#src/features/approvals/approval-details-view.tsx";
import { ApprovalKindIcon } from "#src/features/approvals/approval-field-utils.tsx";
import {
  isOnceOnly,
  type FillPicks,
  type FillTaskItem,
  type PermissionTaskItem,
} from "#src/features/approvals/task-choice.ts";

const FILL_COPY: Readonly<
  Record<
    FillTaskItem["kind"],
    { readonly title: string; readonly picker: string; readonly none: string }
  >
> = {
  login: { title: "Sign in to", picker: "Login", none: "login" },
  card: { title: "Use a card on", picker: "Card", none: "card" },
  identity: {
    title: "Fill in an address on",
    picker: "Address",
    none: "address",
  },
};

function describeItem(item: PermissionTaskItem): string {
  return item.type === "action"
    ? item.label
    : `${FILL_COPY[item.kind].title} ${item.domain}`;
}

function SavedItemPicker({
  label,
  choices,
  value,
  allowNone = false,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly choices: readonly FillChoice[];
  readonly value: string | null;
  readonly allowNone?: boolean;
  readonly disabled: boolean;
  readonly onChange: (id: string | null) => void;
}) {
  return (
    <label className="iris-task-picker">
      <span>{label}</span>
      <select
        className="iris-native-select"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value === "" ? null : event.target.value);
        }}
      >
        {allowNone ? <option value="">None</option> : null}
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.hint === ""
              ? choice.title
              : `${choice.title} (${choice.hint})`}
          </option>
        ))}
      </select>
    </label>
  );
}

function FillDetails({
  item,
  pick,
  disabled,
  onPick,
}: {
  readonly item: FillTaskItem;
  readonly pick: FillPicks[string] | undefined;
  readonly disabled: boolean;
  readonly onPick: (pick: FillPicks[string]) => void;
}) {
  const copy = FILL_COPY[item.kind];
  if (pick === undefined) {
    return (
      <p className="iris-approval-hint">
        The vault has no {copy.none} for {item.domain}. Add one there first.
      </p>
    );
  }
  return (
    <div className="iris-approval-card-body">
      <SavedItemPicker
        label={copy.picker}
        choices={item.choices}
        value={pick.itemId}
        disabled={disabled}
        onChange={(id) => {
          if (id !== null) onPick({ ...pick, itemId: id });
        }}
      />
      {item.includeIdentity ? (
        <SavedItemPicker
          label="Address"
          choices={item.identityChoices}
          value={pick.identityItemId}
          allowNone
          disabled={disabled}
          onChange={(id) => {
            onPick({ ...pick, identityItemId: id });
          }}
        />
      ) : null}
      {item.kind === "login" ? (
        <p className="iris-approval-hint">
          Once signed in, Iris can also use a card saved on this site.
        </p>
      ) : null}
    </div>
  );
}

/** Everything the task will do, each with its reason. */
export function TaskItems({
  task,
  picks,
  disabled,
  compact,
  onPick,
}: {
  readonly task: PermissionTask;
  readonly picks: FillPicks;
  readonly disabled: boolean;
  readonly compact: boolean;
  readonly onPick: (index: string, pick: FillPicks[string]) => void;
}) {
  const isOnlyChoice = task.durations.length === 1;
  return (
    <ul className="iris-task-items">
      {task.items.map((item, position) => {
        const index = String(position);
        const label = describeItem(item);
        return (
          <li key={index} className="iris-task-item">
            <div className="iris-approval-meta-row">
              <span className="iris-approval-kind-icon" aria-hidden="true">
                <ApprovalKindIcon kind={item.kind} size={13} />
              </span>
              {label === task.title ? null : (
                <span className="iris-approval-title">{label}</span>
              )}
              {!isOnlyChoice && isOnceOnly(item) ? (
                <span className="iris-approval-tag">Always asks</span>
              ) : null}
            </div>
            {item.reason === undefined ? null : (
              <p className="iris-approval-hint">{item.reason}</p>
            )}
            {item.type === "action" ? (
              <ApprovalDetailsView item={item} compact={compact} />
            ) : (
              <FillDetails
                item={item}
                pick={picks[index]}
                disabled={disabled}
                onPick={(pick) => {
                  onPick(index, pick);
                }}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
