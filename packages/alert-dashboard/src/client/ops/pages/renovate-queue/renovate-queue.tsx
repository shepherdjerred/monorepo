import {
  Banner,
  Button,
  describeCount,
  FilterBar,
  filtersActive,
  isEditableTarget,
  Kbd,
  Popover,
  State,
} from "@shepherdjerred/console-ui";
import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { RefCallback } from "react";

import "#styles/renovate-queue.css";

import { EVIDENCE_FILTER_OPTIONS } from "#client/ops/pages/renovate-evidence.ts";
import { ecosystemOf, GROUP_SORTS } from "./renovate-group-facts.ts";
import { inTab } from "./renovate-group-state.ts";
import type { UpdateGroup } from "./renovate-groups.ts";
import { RenovateQueueTable } from "./renovate-queue-table.tsx";
import { STATUS } from "#client/ops/pages/renovate-ranking-rows.ts";
import {
  EFFORT,
  RankingFilter,
  ScanFailure,
  ScanSummary,
  URGENCY,
} from "#client/ops/pages/renovate-scan.tsx";
import { ALL, type RenovateQueue } from "./use-renovate-queue.ts";

type Filters = RenovateQueue["filters"];

const SEARCH_ID = "renovate-queue-search";
const SORT_ID = "renovate-queue-sort";

function onQueueKey(event: KeyboardEvent, toggleAll: () => void): void {
  if (event.defaultPrevented || event.repeat) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isEditableTarget(event.target)) return;
  if (event.key === "/") {
    const input = document.querySelector<HTMLInputElement>(`#${SEARCH_ID}`);
    if (input === null) return;
    event.preventDefault();
    input.focus();
    input.select();
  } else if (event.key === "e") {
    event.preventDefault();
    toggleAll();
  }
}

/**
 * `/` finds an update and `e` opens or closes every row, while the element
 * this ref is on is mounted; each render listens anew with its own rows.
 * `FilterBar` takes its field's id rather than a ref, so console-ui's
 * `useSearchShortcut` cannot reach it.
 */
function queueKeys(toggleAll: () => void): RefCallback<HTMLElement> {
  const onKeyDown = (event: KeyboardEvent): void => {
    onQueueKey(event, toggleAll);
  };
  return (element) => {
    if (element === null) return;
    const target = element.ownerDocument;
    target.addEventListener("keydown", onKeyDown);
    return () => {
      target.removeEventListener("keydown", onKeyDown);
    };
  };
}

/** Whether a group's updates differ enough to be under several tabs. */
function inSeveralTabs({ rows }: UpdateGroup): boolean {
  const tabs = (["action", "ready", "baking"] as const).filter((tab) =>
    rows.some((row) => inTab(row, tab)),
  );
  return tabs.length > 1;
}

function filtersLabel(active: number): string {
  return active === 0 ? "Filters" : `Filters (${String(active)})`;
}

/** The less used filters; on a phone the ecosystem moves in here too. */
function MoreFilters({
  filters,
  ecosystems,
  onChange,
}: {
  readonly filters: Filters;
  readonly ecosystems: readonly string[];
  readonly onChange: (filters: Filters) => void;
}): React.JSX.Element {
  const { ecosystem, urgency, effort, status, evidence } = filters;
  const active = [urgency, effort, status, evidence].filter(
    (value) => value !== ALL,
  ).length;
  return (
    <Popover
      title="Filters"
      size="sm"
      trigger={
        <Button>
          <span className="ren-wide-only">{filtersLabel(active)}</span>
          <span className="ren-phone-only">
            {filtersLabel(active + (ecosystem === ALL ? 0 : 1))}
          </span>
        </Button>
      }
    >
      <div className="ren-filters">
        <div className="ren-phone-only">
          <RankingFilter
            label="Ecosystem"
            options={Object.fromEntries(ecosystems.map((name) => [name, name]))}
            value={ecosystem}
            onChange={(value) => {
              onChange({ ...filters, ecosystem: value });
            }}
          />
        </div>
        <RankingFilter
          label="Urgency"
          options={URGENCY}
          value={urgency}
          onChange={(value) => {
            onChange({ ...filters, urgency: value });
          }}
        />
        <RankingFilter
          label="Effort"
          options={EFFORT}
          value={effort}
          onChange={(value) => {
            onChange({ ...filters, effort: value });
          }}
        />
        <RankingFilter
          label="Status"
          options={STATUS}
          value={status}
          onChange={(value) => {
            onChange({ ...filters, status: value });
          }}
        />
        <RankingFilter
          label="Evidence"
          options={EVIDENCE_FILTER_OPTIONS}
          value={evidence}
          onChange={(value) => {
            onChange({ ...filters, evidence: value });
          }}
        />
      </div>
    </Popover>
  );
}

const SHORTCUTS = [
  { keys: ["j", "k"], does: "Move between groups" },
  { keys: ["Enter"], does: "Open or close the group" },
  { keys: ["/"], does: "Filter updates" },
  { keys: ["e"], does: "Expand or collapse all" },
];

function Shortcuts(): React.JSX.Element {
  return (
    <Popover
      title="Keyboard shortcuts"
      size="sm"
      align="end"
      trigger={
        <Button className="ren-wide-only" aria-label="Keyboard shortcuts">
          ?
        </Button>
      }
    >
      <dl className="ren-shortcuts">
        {SHORTCUTS.map(({ keys, does }) => (
          <div key={does} className="ren-shortcut">
            <dt>
              {keys.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </Popover>
  );
}

function QueueList({
  queue,
  model,
}: {
  readonly queue: RenovateQueue;
  readonly model: NonNullable<RenovateQueue["model"]>;
}): React.JSX.Element {
  const { shown, setTab, filters, setFilters, clearFilters } = queue;
  const { sort, setSort } = queue;
  const { ranking, groups, rows, now, stale } = model;
  const ecosystems = [
    ...new Set(rows.map((row) => ecosystemOf(row))),
  ].toSorted();
  const reset = (): void => {
    clearFilters();
    setTab(ALL);
  };
  const filtered = filtersActive({
    search: filters.search,
    filters: [
      filters.ecosystem,
      filters.urgency,
      filters.effort,
      filters.status,
      filters.evidence,
    ].map((value) => ({ value, defaultValue: ALL })),
  });
  const mixed = groups.some((group) => inSeveralTabs(group));
  return (
    <div ref={queueKeys(queue.toggleAll)}>
      <FilterBar
        search={{
          id: SEARCH_ID,
          label: "Filter updates",
          placeholder: "Filter package, file, PR…",
          value: filters.search,
          onChange: (search) => {
            setFilters({ ...filters, search });
          },
        }}
        // The tabs already count every group, so a count shows only once
        // filters are on, though a screen reader hears each change.
        filters={
          <>
            <select
              className="ren-wide-only"
              aria-label="Ecosystem"
              value={filters.ecosystem}
              onChange={(event) => {
                setFilters({
                  ...filters,
                  ecosystem: event.currentTarget.value,
                });
              }}
            >
              <option value={ALL}>All ecosystems</option>
              {ecosystems.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <MoreFilters
              filters={filters}
              ecosystems={ecosystems}
              onChange={setFilters}
            />
            <span
              role="status"
              className={filtered ? "ren-quiet" : "ui-sr-only"}
            >
              {describeCount(shown.length, groups.length, {
                one: "group",
                other: "groups",
              })}
            </span>
          </>
        }
        active={filtered}
        onClear={clearFilters}
        end={
          <>
            <span className="ren-sort">
              <label htmlFor={SORT_ID}>Sort</label>
              <select
                id={SORT_ID}
                value={sort}
                onChange={(event) => {
                  const picked = event.currentTarget.value;
                  const next = GROUP_SORTS.find(
                    ({ value }) => value === picked,
                  );
                  if (next !== undefined) setSort(next.value);
                }}
              >
                {GROUP_SORTS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </span>
            <Shortcuts />
          </>
        }
      />
      {mixed ? (
        <p className="ren-note">
          A group whose updates differ can appear in more than one tab.
        </p>
      ) : null}
      {shown.length === 0 ? (
        <State
          kind="empty"
          action={<Button onClick={reset}>Reset filters</Button>}
        >
          No matching groups.
        </State>
      ) : (
        <RenovateQueueTable
          groups={shown}
          now={now}
          dispositions={ranking.dispositions}
          stale={stale}
          link={queue.link}
          linkedIds={queue.linkedIds}
          openIds={queue.openIds}
          onToggle={queue.toggleOne}
        />
      )}
    </div>
  );
}

/** The grouped queue, or why the pending updates cannot be listed. */
export function RenovateQueueBody({
  queue,
  renovate,
  snapshotStale,
}: {
  readonly queue: RenovateQueue;
  readonly renovate: RenovateFacet;
  /** Hub's own copy of the data is past its refresh window. */
  readonly snapshotStale: boolean;
}): React.JSX.Element {
  const { model } = queue;
  if (model === undefined) {
    return (
      <>
        <ScanFailure attempt={renovate.latestAttempt} />
        <State kind="error">
          Pending updates are unknown: no dependency scan has succeeded yet.
        </State>
      </>
    );
  }
  const { snapshot } = model.ranking;
  const attempt = model.ranking.latestAttempt ?? renovate.latestAttempt;
  return (
    <>
      <ScanFailure attempt={attempt} />
      {snapshotStale ? (
        <Banner severity="warning">
          Hub has not received new dependency data recently. Updates may be
          missing or already done.
        </Banner>
      ) : null}
      {model.stale ? (
        <Banner severity="warning">
          Stale scan. Renovate opens no new pull requests until a fresh scan
          succeeds.
        </Banner>
      ) : null}
      {model.rows.length === 0 ? (
        <State kind="empty">
          {snapshot.coverage === "complete"
            ? "No dependency updates."
            : "No dependency updates found, but the last scan could not look up every dependency."}
        </State>
      ) : (
        <QueueList queue={queue} model={model} />
      )}
      <div className="ren-scan">
        <ScanSummary
          snapshot={snapshot}
          attempt={attempt}
          rows={model.rows}
          hasEnrichment={renovate.enrichmentByCandidate !== undefined}
          stale={model.stale}
        />
      </div>
    </>
  );
}
