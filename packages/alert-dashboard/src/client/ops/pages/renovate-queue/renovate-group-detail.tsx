import { Temporal } from "@js-temporal/polyfill";
import { Button, Chip, CopyButton } from "@shepherdjerred/console-ui";
import type { RenovateRankedQueue } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { useId, useState } from "react";

import { formatInstant } from "#client/time.ts";
import { toneProps } from "#client/visuals/pill.ts";

import { EVIDENCE_BUCKET_CHIP } from "#client/ops/pages/renovate-evidence.ts";
import {
  groupBake,
  groupCommands,
  groupPullRequests,
  rowVersion,
} from "./renovate-group-facts.ts";
import { FixMark, PullLink, StateGlyph } from "./renovate-group-marks.tsx";
import {
  bundleSize,
  fixedAdvisories,
  isAdvisory,
  rowTarget,
  updateState,
} from "./renovate-group-state.ts";
import { groupUrgency, type VisibleGroup } from "./renovate-groups.ts";
import { RankingDetails } from "#client/ops/pages/renovate-ranking-details.tsx";
import type { RankedRow } from "#client/ops/pages/renovate-ranking-rows.ts";
import { EFFORT, URGENCY } from "#client/ops/pages/renovate-scan.tsx";

const ITEM_CAP = 5;
const NOTE_CAP = 4;

/** How many of a list to show at first; never hides a single one. */
function capOf(count: number, cap: number): number {
  return count === cap + 1 ? count : cap;
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function summaryText(group: VisibleGroup): string {
  const [first] = group.rows;
  if (first !== undefined && group.rows.length === 1) {
    return first.candidate.rationale;
  }
  if (group.rows.every((row) => isAdvisory(row))) {
    return `${plural(group.rows.length, "bulletin")} from the same security feed. Each one needs its own review.`;
  }
  const files = new Set(
    group.rows.flatMap((row) =>
      row.group.alternatives.map(({ target }) => target.filePath),
    ),
  );
  const origin =
    group.repository === undefined
      ? "that Renovate or one release ties together"
      : `from ${group.repository}`;
  return `${plural(group.rows.length, "update")} ${origin}, declared in ${plural(files.size, "file")}.`;
}

/** What an advisory fix is credited to; bundle members share one subject. */
function fixSubject(
  { candidate, version }: NonNullable<ReturnType<typeof fixedAdvisories>>,
  name: string,
): string {
  const size = bundleSize({ candidate });
  const subject =
    size === 1
      ? name
      : `The bundle of ${plural(size, "package")} with ${candidate.targets[0]?.packageName ?? name}`;
  return version === undefined ? subject : `${subject} at ${version}`;
}

/**
 * What to know before acting: fixed advisories and breaking changes first,
 * then what blocks it. The text of a lone update already names its advisories.
 * A change only one of several updates has names that update, and an advisory
 * found for a whole Renovate bundle names the bundle.
 */
function summaryNotes(group: VisibleGroup): string[] {
  const breaking = group.rows.flatMap((row) =>
    (row.entries ?? []).flatMap((entry) =>
      (entry.delta?.breakingChanges ?? []).map((text) => ({
        text,
        name: row.group.name,
      })),
    ),
  );
  const changes = [...Map.groupBy(breaking, ({ text }) => text)].map(
    ([text, [first, ...others]]) =>
      first === undefined || group.rows.length === 1 || others.length > 0
        ? text
        : `${first.name}: ${text}`,
  );
  const fixes = group.rows.flatMap((row) => {
    const fix = fixedAdvisories(row);
    const said = group.rows.length === 1 && fix?.version === undefined;
    return fix === undefined || said
      ? []
      : [`${fixSubject(fix, row.group.name)} fixes ${fix.ids.join(", ")}`];
  });
  const reasons = group.rows.flatMap((row) => [
    ...(row.disposition === undefined ? [] : [row.disposition.reason]),
    ...row.candidate.blockers,
  ]);
  return [...new Set([...fixes, ...changes, ...reasons])];
}

/** What the summary shows, so an opened update does not say it again. */
function summaryTexts(group: VisibleGroup): ReadonlySet<string> {
  const notes = summaryNotes(group);
  return new Set([
    summaryText(group),
    ...notes.slice(0, capOf(notes.length, NOTE_CAP)),
  ]);
}

function summaryMeta(group: VisibleGroup, now: number): string {
  const urgency = `${URGENCY[groupUrgency(group).value]} urgency`;
  const bake = groupBake(group, now);
  if (bake.kind === "baking") {
    return `${urgency} · ${String(Math.floor(bake.elapsed))}/${String(Math.round(bake.required))}d baked`;
  }
  return bake.kind === "baked"
    ? `${urgency} · ${String(bake.days)}d baked`
    : urgency;
}

function Commands({
  commands,
}: {
  readonly commands: readonly string[];
}): React.JSX.Element | null {
  if (commands.length === 0) return null;
  return (
    <ul className="ren-commands" aria-label="Commands">
      {commands.map((command) => (
        <li key={command} className="ren-command">
          <code className="ren-command-text" title={command}>
            {command}
          </code>
          <CopyButton text={command} label="Copy" variant="text" />
        </li>
      ))}
    </ul>
  );
}

function GroupSummary({
  group,
  now,
}: {
  readonly group: VisibleGroup;
  readonly now: number;
}): React.JSX.Element {
  const notes = summaryNotes(group);
  const cap = capOf(notes.length, NOTE_CAP);
  const hidden = notes.length - cap;
  const pulls = groupPullRequests(group);
  return (
    <section className="ren-column" aria-label={`${group.name} summary`}>
      <div className="ren-column-head">
        <h3 className="ren-kicker">Summary</h3>
        <span className="ren-column-meta">{summaryMeta(group, now)}</span>
      </div>
      <p className="ren-summary">{summaryText(group)}</p>
      {notes.length === 0 ? null : (
        <ul className="ren-notes">
          {notes.slice(0, cap).map((note) => (
            <li key={note}>{note}</li>
          ))}
          {hidden > 0 ? (
            <li>{`${String(hidden)} more in the included items`}</li>
          ) : null}
        </ul>
      )}
      {pulls.length === 0 ? null : (
        <ul className="ren-pulls" aria-label="Pull requests">
          {pulls.map((pull) => (
            <li key={pull.url}>
              <PullLink pull={pull} />
            </li>
          ))}
        </ul>
      )}
      <Commands commands={groupCommands(group)} />
    </section>
  );
}

function itemName(row: RankedRow): string {
  return isAdvisory(row)
    ? (rowTarget(row)?.targetValue ?? row.group.name)
    : row.group.name;
}

/**
 * Says an update was assessed with the rest of its Renovate bundle, or, for
 * one assessed alone, marks a fix that others in the group do not have.
 */
function BundleOrFix({
  row,
  group,
}: {
  readonly row: RankedRow;
  readonly group: VisibleGroup;
}): React.JSX.Element | null {
  const size = bundleSize(row);
  if (size > 1) {
    return <span>{`Assessed as a bundle of ${String(size)} packages`}</span>;
  }
  const fix = fixedAdvisories(row);
  const all = group.rows.every((each) => fixedAdvisories(each) !== undefined);
  return fix === undefined || all ? null : <FixMark version={fix.version} />;
}

/**
 * The ranked table's columns for one update, without those that are the same
 * for the whole group: its row and summary already say them.
 */
function ItemFacts({
  row,
  group,
  now,
}: {
  readonly row: RankedRow;
  readonly group: VisibleGroup;
  readonly now: number;
}): React.JSX.Element {
  const { candidate } = row;
  const state = updateState(row);
  const varies = (fact: (each: RankedRow) => unknown): boolean =>
    new Set(group.rows.map((each) => fact(each))).size > 1;
  const evidence = EVIDENCE_BUCKET_CHIP[row.evidence];
  return (
    <div className="ren-facts">
      {group.stateCount === group.rows.length ? null : (
        <StateGlyph state={state} />
      )}
      <BundleOrFix row={row} group={group} />
      {varies((each) => each.candidate.urgency) ? (
        <span>{`${URGENCY[candidate.urgency]} urgency`}</span>
      ) : null}
      {varies((each) => each.candidate.effort) ? (
        <span>{`Effort ${EFFORT[candidate.effort]}`}</span>
      ) : null}
      {row.group.selected === undefined && !isAdvisory(row) ? (
        <span>No verified upgrade yet</span>
      ) : null}
      {candidate.bake.eligibleAt === null ? null : (
        <span>
          {Temporal.Instant.from(candidate.bake.eligibleAt).epochMilliseconds >
          now
            ? "Bake ends"
            : "Bake ended"}{" "}
          <time dateTime={candidate.bake.eligibleAt}>
            {formatInstant(candidate.bake.eligibleAt)}
          </time>
        </span>
      )}
      <Chip {...toneProps(evidence.tone)}>{`Notes: ${evidence.label}`}</Chip>
      {row.hasOfficialPost ? (
        <Chip {...toneProps("info")}>Official post</Chip>
      ) : null}
      {row.status !== "manual" && row.group.selected?.manual === true ? (
        <Chip>Manual</Chip>
      ) : null}
      {row.hasBreaking && state.kind !== "breaking" ? (
        <Chip {...toneProps("error")}>Breaking</Chip>
      ) : null}
    </div>
  );
}

function IncludedItem({
  row,
  mixed,
  open,
  controls,
  onToggle,
}: {
  readonly row: RankedRow;
  /** The group's updates differ in state, so each names its own. */
  readonly mixed: boolean;
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
}): React.JSX.Element {
  const name = itemName(row);
  return (
    <li>
      <button
        type="button"
        className="ren-item"
        aria-expanded={open}
        aria-controls={open ? controls : undefined}
        onClick={onToggle}
      >
        <span className="ren-item-name" title={name}>
          {name}
        </span>
        {mixed ? <StateGlyph state={updateState(row)} /> : null}
        <span className="ren-item-version" title={rowVersion(row)}>
          {rowVersion(row)}
        </span>
        <span className="ren-item-more">{open ? "Hide" : "Details"}</span>
      </button>
    </li>
  );
}

/**
 * An opened group: what it is and what to do on the left, the updates it
 * joins on the right, and the full assessment of the update picked there
 * underneath, at the width its release notes need.
 */
export function GroupDetail({
  group,
  now,
  dispositions,
  stale,
  linkedIds,
}: {
  readonly group: VisibleGroup;
  readonly now: number;
  readonly dispositions: RenovateRankedQueue["dispositions"];
  readonly stale: boolean;
  /** Updates the URL asks to show; the first one opens with the group. */
  readonly linkedIds: ReadonlySet<string>;
}): React.JSX.Element {
  const linkedIndex = group.rows.findIndex((row) =>
    linkedIds.has(row.group.id),
  );
  const [openId, setOpenId] = useState(group.rows[linkedIndex]?.group.id);
  const cap = capOf(group.rows.length, ITEM_CAP);
  const [showAll, setShowAll] = useState(linkedIndex >= cap);
  const assessmentId = useId();
  const opened = group.rows.find((row) => row.group.id === openId);
  const count = String(group.rows.length);
  return (
    <div className="ren-detail">
      <div className="ren-columns">
        <GroupSummary group={group} now={now} />
        <section
          className="ren-column"
          aria-label={`${group.name} included items`}
        >
          <div className="ren-column-head">
            <h3 className="ren-kicker">Included items</h3>
            <span className="ren-column-meta">
              {group.rows.length === group.total
                ? count
                : `${count} of ${String(group.total)}`}
            </span>
          </div>
          <ul className="ren-items">
            {group.rows.slice(0, showAll ? undefined : cap).map((row) => (
              <IncludedItem
                key={row.group.id}
                row={row}
                mixed={group.stateCount < group.rows.length}
                open={row === opened}
                controls={assessmentId}
                onToggle={() => {
                  setOpenId(row === opened ? undefined : row.group.id);
                }}
              />
            ))}
          </ul>
          {group.rows.length > cap ? (
            <Button
              aria-expanded={showAll}
              onClick={() => {
                setShowAll(!showAll);
              }}
            >
              {showAll ? "Show fewer" : `Show all ${count}`}
            </Button>
          ) : null}
        </section>
      </div>
      {opened === undefined ? null : (
        <section
          id={assessmentId}
          className="ren-assessment"
          aria-label={`${itemName(opened)} assessment`}
        >
          <h3 className="ren-assessment-title">{itemName(opened)}</h3>
          <ItemFacts row={opened} group={group} now={now} />
          <RankingDetails
            {...opened}
            alreadySaid={summaryTexts(group)}
            dispositions={dispositions}
            stale={stale}
          />
        </section>
      )}
    </div>
  );
}
