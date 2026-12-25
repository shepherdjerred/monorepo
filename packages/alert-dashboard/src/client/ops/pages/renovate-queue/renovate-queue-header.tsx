import { Button, Tabs } from "@shepherdjerred/console-ui";
import { LockIcon } from "lucide-react";

import { inTab, type QueueTab } from "./renovate-group-state.ts";
import type { RenovateQueue } from "./use-renovate-queue.ts";

const TABS: readonly { readonly value: QueueTab; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "action", label: "Action" },
  { value: "ready", label: "Ready" },
  { value: "baking", label: "Baking" },
];

/** The header's tabs; each counts the groups with an update in that state. */
export function QueueTabs({
  queue,
}: {
  readonly queue: RenovateQueue;
}): React.JSX.Element | null {
  const { model, tab, setTab } = queue;
  if (model === undefined) return null;
  return (
    <Tabs
      label="Show"
      value={tab}
      onChange={setTab}
      options={TABS.map((option) => ({
        ...option,
        count: model.groups.filter(({ rows }) =>
          rows.some((row) => inTab(row, option.value)),
        ).length,
      }))}
    />
  );
}

/** How far grouping shortens the list: "328 → 229 · 30% grouped". */
function QueueRatio({
  queue,
}: {
  readonly queue: RenovateQueue;
}): React.JSX.Element | null {
  const { model } = queue;
  if (model === undefined || model.rows.length === 0) return null;
  const [updates, groups] = [model.rows.length, model.groups.length];
  const saved = Math.round((1 - groups / updates) * 100);
  return (
    <span className="ren-ratio">
      <span aria-hidden="true">
        {`${String(updates)} → ${String(groups)} · ${String(saved)}% grouped`}
      </span>
      <span className="ui-sr-only">
        {`${String(updates)} updates in ${String(groups)} groups`}
      </span>
    </span>
  );
}

export function QueueActions({
  queue,
}: {
  readonly queue: RenovateQueue;
}): React.JSX.Element {
  return (
    <>
      <QueueRatio queue={queue} />
      <span className="ren-readonly">
        <LockIcon aria-hidden="true" />
        Read only
      </span>
      {queue.model === undefined || queue.model.rows.length === 0 ? null : (
        <Button className="ren-wide-only" onClick={queue.toggleAll}>
          {queue.allOpen ? "Collapse all" : "Expand all"}
        </Button>
      )}
    </>
  );
}
