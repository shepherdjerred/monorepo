import {
  Button,
  ICONS,
  Meter,
  useRowNavigation,
} from "@shepherdjerred/console-ui";
import type { RenovateRankedQueue } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { Fragment, useId, useRef, useState } from "react";

import { GroupDetail } from "./renovate-group-detail.tsx";
import {
  ecosystemOf,
  groupBake,
  groupEffort,
  groupVersion,
  leadPullRequest,
  type GroupBake,
} from "./renovate-group-facts.ts";
import type { VisibleGroup } from "./renovate-groups.ts";
import { FixMark, PullLink, StateGlyph } from "./renovate-group-marks.tsx";
import { EFFORT } from "#client/ops/pages/renovate-scan.tsx";

const ROW_CAP = 25;

function UpdateCell({
  group,
}: {
  readonly group: VisibleGroup;
}): React.JSX.Element {
  const shown = group.rows.length;
  const ecosystems = [
    ...new Set(group.rows.map((row) => ecosystemOf(row))),
  ].toSorted();
  return (
    <span className="ren-update">
      <span className="ren-name" title={group.name}>
        {group.name}
      </span>
      {group.total === 1 ? null : (
        <span className="ren-count" data-sev={group.state.severity}>
          <span aria-hidden="true">
            {shown === group.total
              ? `×${String(shown)}`
              : `×${String(shown)} of ${String(group.total)}`}
          </span>
          <span className="ui-sr-only">
            {shown === group.total
              ? `${String(shown)} updates`
              : `${String(shown)} of ${String(group.total)} updates match`}
          </span>
        </span>
      )}
      {group.fix === undefined ? null : <FixMark version={group.fix.version} />}
      <span className="ren-ecosystem">{ecosystems.join(" + ")}</span>
    </span>
  );
}

function StateCell({
  group,
}: {
  readonly group: VisibleGroup;
}): React.JSX.Element {
  const { state, stateCount, rows } = group;
  return (
    <span className="ren-status">
      <StateGlyph state={state} />
      {stateCount === rows.length ? null : (
        <span className="ren-status-count">
          <span aria-hidden="true">
            {`${String(stateCount)}/${String(rows.length)}`}
          </span>
          <span className="ui-sr-only">
            {`${String(stateCount)} of ${String(rows.length)} updates`}
          </span>
        </span>
      )}
    </span>
  );
}

function VersionCell({
  group,
}: {
  readonly group: VisibleGroup;
}): React.JSX.Element {
  const { text, others, type } = groupVersion(group);
  const breaking =
    group.state.kind !== "breaking" &&
    group.rows.some((row) => row.hasBreaking);
  return (
    <span className="ren-version">
      <span className="ren-range" title={text}>
        {text}
      </span>
      {others === 0 ? null : (
        <span className="ren-type">
          <span aria-hidden="true">{`+${String(others)}`}</span>
          <span className="ui-sr-only">
            {`and ${String(others)} other version ${others === 1 ? "change" : "changes"}`}
          </span>
        </span>
      )}
      {type === undefined ? null : <span className="ren-type">{type}</span>}
      {breaking ? <span className="ren-breaking">breaking</span> : null}
    </span>
  );
}

function daysLeft([soonest, latest]: readonly [number, number]): string {
  return soonest === latest
    ? `${String(soonest)}d left`
    : `${String(soonest)}–${String(latest)}d left`;
}

function BakeText({
  bake,
  name,
}: {
  readonly bake: GroupBake;
  readonly name: string;
}): React.JSX.Element {
  if (bake.kind === "manual") return <span className="ren-quiet">Manual</span>;
  if (bake.kind === "unverified") {
    return <span className="ren-quiet">Age unverified</span>;
  }
  if (bake.kind === "baked") {
    return <span className="ren-days">{`${String(bake.days)}d baked`}</span>;
  }
  return (
    <Meter
      severity="info"
      label={`Bake period for ${name}`}
      value={bake.elapsed}
      max={bake.required}
      text={daysLeft(bake.daysLeft)}
      format={(days) => `${String(Math.floor(days))} days`}
      detail={daysLeft(bake.daysLeft)}
    />
  );
}

function BakeCell({
  group,
  now,
}: {
  readonly group: VisibleGroup;
  readonly now: number;
}): React.JSX.Element {
  const lead = leadPullRequest(group);
  const bake = <BakeText bake={groupBake(group, now)} name={group.name} />;
  if (lead === undefined) return bake;
  const { pull, others } = lead;
  return (
    <span className="ren-pull">
      <PullLink pull={pull} />
      {others === "" ? null : <span className="ren-quiet">{`+${others}`}</span>}
      {others !== "" || pull.state === "open" ? null : bake}
    </span>
  );
}

function GroupRow({
  group,
  now,
  open,
  current,
  detailId,
  onToggle,
}: {
  readonly group: VisibleGroup;
  readonly now: number;
  readonly open: boolean;
  readonly current: boolean;
  readonly detailId: string;
  readonly onToggle: () => void;
}): React.JSX.Element {
  const effort = groupEffort(group).value;
  const Twist = open ? ICONS.collapse : ICONS.expand;
  return (
    <tr
      data-key={group.id}
      data-current={current ? "" : undefined}
      aria-current={current ? "true" : undefined}
    >
      <th scope="row" className="ui-fill">
        <span className="ren-lead">
          <button
            type="button"
            className="ui-twist"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            aria-label={`${open ? "Collapse" : "Expand"} details for ${group.name}`}
            onClick={onToggle}
          >
            <Twist aria-hidden="true" />
          </button>
          <UpdateCell group={group} />
        </span>
      </th>
      <td data-label="State">
        <StateCell group={group} />
      </td>
      <td data-label="Version">
        <VersionCell group={group} />
      </td>
      <td data-label="Bake / PR">
        <BakeCell group={group} now={now} />
      </td>
      <td data-label="Effort" className="ui-num">
        {effort === "l" || effort === "xl" ? (
          <strong>{EFFORT[effort]}</strong>
        ) : (
          EFFORT[effort]
        )}
      </td>
    </tr>
  );
}

/** Which rows are listed, and which of them is the one j and k are on. */
function useListedRows(
  groups: readonly VisibleGroup[],
  linkedIds: ReadonlySet<string>,
  onToggle: (id: string) => void,
) {
  const [showAll, setShowAll] = useState(false);
  const [current, setCurrent] = useState<string>();
  const table = useRef<HTMLTableElement>(null);
  // A linked group is listed even when the cap would hide it.
  const cap = Math.max(
    groups.length === ROW_CAP + 1 ? groups.length : ROW_CAP,
    groups.findLastIndex(({ rows }) =>
      rows.some((row) => linkedIds.has(row.group.id)),
    ) + 1,
  );
  const listed = showAll ? groups : groups.slice(0, cap);
  const navigation = useRowNavigation({
    keys: listed.map(({ id }) => id),
    current,
    onChange: (id) => {
      setCurrent(id);
      const rows = table.current?.querySelectorAll<HTMLElement>("tr[data-key]");
      [...(rows ?? [])]
        .find((row) => row.dataset["key"] === id)
        ?.scrollIntoView({ block: "nearest" });
    },
    onOpen: onToggle,
  });
  return { showAll, setShowAll, current, table, cap, listed, navigation };
}

/**
 * The queue as console-ui's stacking table markup, not its `DataTable`: that
 * one closes every open row whenever its rows change, which here is each
 * filter, sort and minute's refresh, and it cannot be told to open them all.
 */
export function RenovateQueueTable({
  groups,
  now,
  dispositions,
  stale,
  link,
  linkedIds,
  openIds,
  onToggle,
}: {
  readonly groups: readonly VisibleGroup[];
  readonly now: number;
  readonly dispositions: RenovateRankedQueue["dispositions"];
  readonly stale: boolean;
  /** The `?expand=` value, and the updates it names. */
  readonly link: string;
  readonly linkedIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
}): React.JSX.Element {
  const baseId = useId();
  const { showAll, setShowAll, current, table, cap, listed, navigation } =
    useListedRows(groups, linkedIds, onToggle);
  return (
    <div ref={navigation}>
      <div
        className="ui-table-scroll"
        role="region"
        aria-labelledby={`${baseId}-caption`}
        tabIndex={0}
      >
        <table ref={table} className="ui-table ren-table" data-stack="">
          <caption id={`${baseId}-caption`} className="ui-sr-only">
            Grouped Renovate update queue
          </caption>
          <thead>
            <tr>
              <th scope="col">Update</th>
              <th scope="col">State</th>
              <th scope="col">Version</th>
              <th scope="col">Bake / PR</th>
              <th scope="col" className="ui-num">
                Effort
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((group) => {
              const open = openIds.has(group.id);
              // An id in `aria-controls` may not hold spaces, as update names do.
              const detailId = `${baseId}-${encodeURIComponent(group.id)}`;
              return (
                <Fragment key={group.id}>
                  <GroupRow
                    group={group}
                    now={now}
                    open={open}
                    current={current === group.id}
                    detailId={detailId}
                    onToggle={() => {
                      onToggle(group.id);
                    }}
                  />
                  {open ? (
                    <tr id={detailId} className="ui-table-child">
                      <td colSpan={5} data-wrap="">
                        <GroupDetail
                          // A new link picks its own update to show.
                          key={link}
                          group={group}
                          now={now}
                          dispositions={dispositions}
                          stale={stale}
                          linkedIds={linkedIds}
                        />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {groups.length > cap ? (
        <div className="ui-section-foot">
          {showAll
            ? `Showing all ${String(groups.length)}`
            : `Showing ${String(cap)} of ${String(groups.length)}`}
          <Button
            aria-expanded={showAll}
            onClick={() => {
              setShowAll(!showAll);
            }}
          >
            {showAll ? `Show top ${String(cap)}` : "Show all"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
