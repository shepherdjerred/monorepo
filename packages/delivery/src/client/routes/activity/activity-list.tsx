import type {
  ActivityEntry,
  ActivitySubject,
} from "#shared/hub/hub-contract.ts";
import { CatalogReconcileRecordSchema } from "#shared/model/route-contract.ts";
import { Link } from "@tanstack/react-router";
import { Chip, State } from "@shepherdjerred/console-ui";
import { ClockTime } from "#client/components/moment.tsx";
import { ShortSha, TargetLink } from "#client/components/links.tsx";
import { FilterSelect } from "#client/routes/list-page.tsx";
import { Disclosure } from "#client/components/disclosure.tsx";
import {
  Identifier,
  Revision,
  isOpaqueIdentifier,
  versionSetName,
} from "#client/components/identifier.tsx";
import {
  CatalogName,
  catalogNames,
  type CatalogNames,
} from "#client/components/catalog-name.tsx";
import { Status } from "#client/components/status.tsx";
import type {
  CatalogService,
  ChoiceOption,
} from "#client/routes/catalog-filter.ts";
import {
  DecisionActivitySchema,
  PublishedActivitySchema,
  REPEATED_ACTIONS,
  RequestedActivitySchema,
  foldActivity,
  latestStages,
  outcomeOf,
  repeatCount,
} from "./activity-fold.ts";
import { actionLabel, targetName } from "./activity-labels.ts";
import { CatalogReconcile } from "./catalog-reconcile.tsx";

/** An id as people read it: a UUID or digest short, a name as written. */
function Id({ value }: { value: string }) {
  return isOpaqueIdentifier(value) ? (
    <Identifier value={value} />
  ) : (
    <span className="mono">{value}</span>
  );
}

/**
 * Where an entry's deployment, build or version set belongs: its environment
 * (or service) by name and the release it carries, when the list read them.
 */
function Subject({
  subject,
  names,
  release,
}: {
  subject: ActivitySubject;
  names: CatalogNames;
  /** Whether to name the release here; a version set entry already shows it as its link. */
  release: boolean;
}) {
  return (
    <span data-part="where">
      {subject.environmentId === null ? (
        <CatalogName
          name={names.service(subject.serviceId)}
          slug={subject.serviceId}
        />
      ) : (
        <CatalogName
          name={names.environment(subject.environmentId)}
          slug={subject.environmentId}
        />
      )}
      {release && subject.revision !== null && (
        <>
          {" · "}
          <Revision revision={subject.revision} />
        </>
      )}
    </span>
  );
}

/**
 * What the entry is about, linked when the app has a page for it, with the
 * service, environment and release it belongs to beside it. A version set is
 * named by its release number.
 */
function Entity({
  entry,
  names,
  where = true,
}: {
  entry: ActivityEntry;
  names: CatalogNames;
  /** Whether to say where the entity belongs; a request names it itself. */
  where?: boolean;
}) {
  const subject = entry.subject ?? null;
  // A version set is named by its release number when the list read it.
  const release =
    entry.target?.kind === "versionSet" ? (subject?.revision ?? null) : null;
  const asRelease = release !== null;
  const text =
    release === null ? (
      <Id value={entry.entityId} />
    ) : (
      <Revision revision={release} />
    );
  return (
    <span>
      {entry.target === null ? (
        text
      ) : (
        <TargetLink
          target={entry.target}
          label={targetName(entry.target.kind, entry.entityId, release)}
        >
          {text}
        </TargetLink>
      )}
      {where && subject !== null && (
        <Subject subject={subject} names={names} release={!asRelease} />
      )}
    </span>
  );
}

/** Whether an action records something that failed or now needs an operator. */
export function isFailure(action: string) {
  return /[._]failed$/u.test(action) || action.endsWith("recovery_required");
}

/**
 * The action in plain words, its recorded code in the title; a failure
 * carries the failed status beside it. `count` is how many times a folded
 * run repeated it.
 */
function Action({ action, count }: { action: string; count?: number }) {
  const label = actionLabel(action);
  return (
    <span title={action}>
      {isFailure(action) ? <Status value="failed" label={label} /> : label}
      {count !== undefined && count > 1 && (
        <span data-part="count" className="muted">
          {" "}
          ×{count}
        </span>
      )}
    </span>
  );
}

/** What a request recorded: where it deploys, which release, and any override. */
function Requested({
  entry,
  names,
}: {
  entry: ActivityEntry;
  names: CatalogNames;
}) {
  const requested = RequestedActivitySchema.parse(entry.metadata);
  const revision = entry.subject?.revision ?? null;
  return (
    <>
      {requested.environmentId !== undefined && (
        <span>
          to{" "}
          <Link
            to="/environments/$"
            params={{ _splat: requested.environmentId }}
          >
            <CatalogName
              name={names.environment(requested.environmentId)}
              slug={requested.environmentId}
            />
          </Link>
        </span>
      )}
      {requested.versionSetRevisionId !== undefined && (
        <span>
          version set{" "}
          <Link
            to="/versions/$versionSetId"
            params={{ versionSetId: requested.versionSetRevisionId }}
            aria-label={versionSetName(
              revision,
              requested.versionSetRevisionId,
            )}
          >
            {revision === null ? (
              <Id value={requested.versionSetRevisionId} />
            ) : (
              <Revision revision={revision} />
            )}
          </Link>
        </span>
      )}
      {requested.override !== undefined && (
        <span>
          <Chip severity="info">Override</Chip> {requested.override.join("; ")}
        </span>
      )}
    </>
  );
}

/** The failures whose entry carries why they failed, read with the page. */
const REASONED_ACTIONS: ReadonlySet<string> = new Set([
  "worker.recovery_failed",
  "deployment.failed",
  "deployment.recovery_required",
  "build.failed",
  "build.incompatible",
]);

/** What the common actions recorded beside their entity. */
function Recorded({
  entry,
  names,
}: {
  entry: ActivityEntry;
  names: CatalogNames;
}) {
  const outcome = outcomeOf(entry.action);
  // A failure already shows its status beside the action, so it says why, or
  // that nothing recorded why, rather than leaving the reader to wonder.
  if (REASONED_ACTIONS.has(entry.action))
    return entry.reason == null ? (
      <span data-part="reason" className="muted">
        No cause was recorded
      </span>
    ) : (
      <span data-part="reason">{entry.reason}</span>
    );
  if (outcome !== null) return <Status value={outcome} />;
  switch (entry.action) {
    case "deployment.requested": {
      return <Requested entry={entry} names={names} />;
    }
    case "deployment.approve":
    case "deployment.reject": {
      const decision = DecisionActivitySchema.parse(entry.metadata);
      return (
        <>
          <Status
            value={
              entry.action === "deployment.approve" ? "granted" : "rejected"
            }
          />
          {decision.override === true && <Chip severity="info">Override</Chip>}
          {decision.decidedAtPlan === true && <span>at the saved plan</span>}
        </>
      );
    }
    case "build.published": {
      const published = PublishedActivitySchema.parse(entry.metadata);
      return (
        <>
          {published.serviceId !== undefined && entry.subject == null && (
            <CatalogName
              name={names.service(published.serviceId)}
              slug={published.serviceId}
            />
          )}
          {published.sourceRevision !== undefined && (
            <span>
              source <ShortSha sha={published.sourceRevision} />
            </span>
          )}
        </>
      );
    }
    default: {
      return null;
    }
  }
}

/** A run of entries spans more than a moment when its ends are a minute apart. */
const SPAN_MS = 60_000;

/** When a row happened: its clock reading and age, and where a run began. */
function When({ entries }: { entries: [ActivityEntry, ...ActivityEntry[]] }) {
  const [newest] = entries;
  const oldest = entries.at(-1) ?? newest;
  const spans =
    Date.parse(newest.occurredAt) - Date.parse(oldest.occurredAt) >= SPAN_MS;
  return (
    <span data-part="when">
      <ClockTime value={newest.occurredAt} />
      {spans && (
        <small className="muted">
          {" "}
          from <ClockTime value={oldest.occurredAt} />
        </small>
      )}
    </span>
  );
}

/**
 * One deployment's stage writes on this page: each stage once, at what its
 * newest write made it, newest first. A stage written more than once says
 * how many writes it folds.
 */
function StageRun({
  entries,
  names,
}: {
  entries: [ActivityEntry, ...ActivityEntry[]];
  names: CatalogNames;
}) {
  const [newest] = entries;
  return (
    <tr>
      <td data-label="When" data-wrap>
        <When entries={entries} />
      </td>
      <td data-label="Action" data-wrap>
        <Action action={newest.action} />
      </td>
      <td data-label="By" data-wrap>
        <span data-part="actor" className="muted">
          {[...new Set(entries.map((entry) => entry.actor))].join(", ")}
        </span>
      </td>
      <td data-label="About" data-wrap>
        <div className="activity-subject">
          <Entity entry={newest} names={names} />
          <ol data-part="stages" className="activity-stages">
            {latestStages(entries).map((stage) => (
              <li key={stage.entry.id}>
                <span className="mono">{stage.stage}</span>
                <Status value={stage.status} />
                {stage.writes > 1 && (
                  <small className="muted">{stage.writes} updates</small>
                )}
              </li>
            ))}
          </ol>
        </div>
      </td>
    </tr>
  );
}

/**
 * One routine record repeated by one actor: a count, with every entry behind
 * it. A run of builds lists the builds it folds; a run about one thing (a
 * deployment's check-ins, one worker's retirement in one environment) names
 * that thing once and lists when each happened.
 */
function RepeatedRun({
  entries,
  names,
}: {
  entries: [ActivityEntry, ...ActivityEntry[]];
  names: CatalogNames;
}) {
  const [newest] = entries;
  const ofOneThing = !REPEATED_ACTIONS.has(newest.action);
  return (
    <tr>
      <td data-label="When" data-wrap>
        <When entries={entries} />
      </td>
      <td data-label="Action" data-wrap>
        <Action action={newest.action} count={entries.length} />
      </td>
      <td data-label="By" data-wrap>
        <span data-part="actor" className="muted">
          {newest.actor}
        </span>
      </td>
      <td data-label="About" data-wrap>
        <div className="activity-subject">
          {ofOneThing || entries.length === 1 ? (
            <>
              <Entity entry={newest} names={names} />
              <Recorded entry={newest} names={names} />
            </>
          ) : null}
          {entries.length > 1 && (
            <Disclosure
              bleed="inline"
              title={repeatCount(newest.action, entries.length)}
            >
              <ul data-part="repeated" className="activity-repeated">
                {entries.map((entry) => (
                  <li key={entry.id}>
                    {ofOneThing ? (
                      <ClockTime value={entry.occurredAt} />
                    ) : (
                      <>
                        <Entity entry={entry} names={names} />
                        <Recorded entry={entry} names={names} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
      </td>
    </tr>
  );
}

/** What the Show filter accepts besides everything: the URL token and the words its option reads. */
export const PROBLEM_CHOICES: readonly ChoiceOption<"only">[] = [
  { value: "only", label: "Problems only" },
];

/** What the Time range filter accepts besides any time. */
export const WITHIN_CHOICES: readonly ChoiceOption<"hour" | "day">[] = [
  { value: "hour", label: "Last hour" },
  { value: "day", label: "Last 24 hours" },
];

/**
 * The activity filter's scope: everything or only problems, and how far back.
 * Each select is a search parameter, so the URL carries the choice; the same
 * options name what a wrong value could have been.
 */
export function ActivityScope({
  search,
}: {
  search: { problems?: string | undefined; within?: string | undefined };
}) {
  return (
    <>
      <FilterSelect
        label="Show"
        name="problems"
        defaultValue={search.problems ?? ""}
      >
        <option value="">Everything</option>
        {PROBLEM_CHOICES.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Time range"
        name="within"
        defaultValue={search.within ?? ""}
      >
        {WITHIN_CHOICES.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
        <option value="">Any time</option>
      </FilterSelect>
    </>
  );
}

/**
 * The audit trail, one row per entry or folded run: when, what, who, and
 * what it was about. The column labels are for sight; each row reads in
 * order. `services` names the catalog ids the entries carry.
 */
export function ActivityList({
  entries,
  services = [],
}: {
  entries: ActivityEntry[];
  services?: readonly CatalogService[];
}) {
  if (entries.length === 0) return <State kind="empty">No activity yet.</State>;
  const names = catalogNames(services);
  const rows = foldActivity(entries);
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack aria-label="Activity">
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Action</th>
            <th scope="col">By</th>
            <th scope="col">About</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind === "stages")
              return (
                <StageRun
                  key={row.entries[0].id}
                  entries={row.entries}
                  names={names}
                />
              );
            if (row.kind === "repeated")
              return (
                <RepeatedRun
                  key={row.entries[0].id}
                  entries={row.entries}
                  names={names}
                />
              );
            const { entry } = row;
            const catalog =
              entry.action === "catalog.reconciled"
                ? CatalogReconcileRecordSchema.parse(entry.metadata)
                : null;
            return (
              <tr key={entry.id}>
                <td data-label="When" data-wrap>
                  <When entries={[entry]} />
                </td>
                <td data-label="Action" data-wrap>
                  <Action action={entry.action} />
                </td>
                <td data-label="By" data-wrap>
                  <span data-part="actor" className="muted">
                    {entry.actor}
                  </span>
                </td>
                <td data-label="About" data-wrap>
                  <div className="activity-subject">
                    <Entity
                      entry={entry}
                      names={names}
                      where={entry.action !== "deployment.requested"}
                    />
                    <Recorded entry={entry} names={names} />
                    {catalog !== null && <CatalogReconcile result={catalog} />}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
