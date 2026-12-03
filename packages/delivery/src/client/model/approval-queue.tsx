import { Link } from "@tanstack/react-router";
import { Chip, Section, State } from "@shepherdjerred/console-ui";
import type { ApprovalQueueItem } from "#shared/model/contract.ts";
import { Status } from "#client/components/status.tsx";
import {
  RelativeTime,
  formatRelative,
  useNow,
} from "@shepherdjerred/console-ui";
import {
  Identifier,
  Revision,
  revisionLabel,
  shortIdentifier,
} from "#client/components/identifier.tsx";
import { Disclosure } from "#client/components/disclosure.tsx";
import { awaitsDecision } from "./view.ts";

/** The catalog names an approval row leads with: a service and its environments. */
export type ApprovalCatalog = readonly {
  id: string;
  title: string;
  environments: readonly { id: string; name: string }[];
}[];

/** A deployment whose list row carries its set revision's number. */
export type KnownRevision = { id: string; versionSetRevision: number };

/** A slug as words, for an id the catalog does not hold: `starlight-karma-bot` is "Starlight Karma Bot". */
function slugWords(slug: string) {
  return slug
    .split("-")
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
}

/** The number a revision id ends in, `scout-prod/2` being 2, or null. */
function revisionNumber(id: string) {
  const [, digits] = /\/(\d+)$/u.exec(id) ?? [];
  return digits === undefined ? null : Number(digits);
}

/** A recipe or configuration revision as people say it: `recipe 2`, its full id in the title. */
function RevisionPart({ kind, id }: { kind: string; id: string }) {
  const number = revisionNumber(id) ?? undefined;
  return (
    <span title={id}>
      {kind} {number ?? <span className="mono">{id}</span>}
    </span>
  );
}

type Names = {
  service: (item: ApprovalQueueItem) => string;
  environment: (item: ApprovalQueueItem) => string;
  revision: (item: ApprovalQueueItem) => number | undefined;
};

function namesFrom(
  services: ApprovalCatalog,
  revisions: readonly KnownRevision[],
): Names {
  const titles = new Map(
    services.map((service) => [service.id, service.title]),
  );
  const environments = new Map(
    services.flatMap((service) =>
      service.environments.map((environment) => [
        environment.id,
        environment.name,
      ]),
    ),
  );
  const numbers = new Map(
    revisions.map((row) => [row.id, row.versionSetRevision]),
  );
  return {
    // An id the catalog does not hold (a retired service, a catalog not loaded
    // yet) is still said as words, never as its slug.
    service: (item) => titles.get(item.serviceId) ?? slugWords(item.serviceId),
    environment: (item) =>
      environments.get(item.environmentId) ??
      item.environmentId.split("/").at(-1) ??
      item.environmentId,
    revision: (item) => item.versionSetRevision ?? numbers.get(item.id),
  };
}

/**
 * What an approval row calls its state. An undecided approval, or a saved
 * plan that waits for a decision while its deployment runs, is "awaiting
 * approval", as the overview, deployments and pipelines call the same state;
 * the approval's own word for it is "pending".
 */
function approvalWords(item: ApprovalQueueItem) {
  const status = item.approval?.status ?? item.status;
  return status === "pending" || item.awaitingPlanDecision
    ? "awaiting_approval"
    : status;
}

function ApprovalState({ item }: { item: ApprovalQueueItem }) {
  return (
    <span className="detail-summary">
      <Status value={approvalWords(item)} />
      {item.approval?.override === true && (
        <Chip severity="info">Override</Chip>
      )}
      {item.awaitingPlanDecision && (
        <Chip severity="warning">Saved plan awaits decision</Chip>
      )}
    </span>
  );
}

/** The set revision the deployment would select: its number when known, else its short id. */
function Release({
  item,
  number,
}: {
  item: ApprovalQueueItem;
  number: number | undefined;
}) {
  const id = item.selection?.versionSetRevisionId ?? item.versionSetRevisionId;
  const label =
    number === undefined ? shortIdentifier(id) : revisionLabel(number);
  return (
    <>
      <Link
        to="/versions/$versionSetId"
        params={{ versionSetId: id }}
        aria-label={`Version set ${label}`}
      >
        {number === undefined ? (
          <Identifier value={id} />
        ) : (
          <Revision revision={number} />
        )}
      </Link>
      {item.selection !== null && (
        <small className="release-parts">
          <RevisionPart kind="recipe" id={item.selection.recipeRevisionId} /> ·{" "}
          <RevisionPart
            kind="configuration"
            id={item.selection.configurationRevisionId}
          />
        </small>
      )}
    </>
  );
}

function ApprovalRow({
  item,
  names,
}: {
  item: ApprovalQueueItem;
  names: Names;
}) {
  const at = useNow();
  const number = names.revision(item);
  const release = number === undefined ? "" : ` ${revisionLabel(number)}`;
  return (
    <tr>
      <th scope="row" data-wrap>
        <Link
          to="/deployments/$deploymentId"
          params={{ deploymentId: item.id }}
          title={`${item.serviceId} · ${item.environmentId}`}
          aria-label={`Deployment to ${names.service(item)} · ${names.environment(item)} (${item.environmentId}), ${item.kind}${release}, requested ${formatRelative(item.createdAt, at)}`}
        >
          {names.service(item)} · {names.environment(item)}
        </Link>
        <small>
          {item.kind}
          {release}
        </small>
      </th>
      <td data-label="Approval">
        <ApprovalState item={item} />
      </td>
      <td data-label="Release" data-wrap>
        <div>
          <Release item={item} number={number} />
        </div>
      </td>
      <td data-label="Requested" data-wrap>
        <div>
          <RelativeTime value={item.createdAt} />
          <small>{item.requestedBy}</small>
        </div>
      </td>
    </tr>
  );
}

function ApprovalTable({
  items,
  caption,
  names,
}: {
  items: ApprovalQueueItem[];
  caption: string;
  names: Names;
}) {
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack>
        <caption className="ui-sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Deployment</th>
            <th scope="col">Approval</th>
            <th scope="col">Release</th>
            <th scope="col">Requested</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <ApprovalRow key={item.id} item={item} names={names} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Approvals waiting for a decision first and apart, then those recently
 * decided, then the expired ones collapsed behind their count (4.13). Each row
 * leads with its service and environment as the overview names them.
 */
export function ApprovalQueue({
  items,
  services = [],
  revisions = [],
}: {
  items: ApprovalQueueItem[];
  services?: ApprovalCatalog;
  revisions?: readonly KnownRevision[];
}) {
  const names = namesFrom(services, revisions);
  const waiting = items.filter((item) => awaitsDecision(item));
  const expired = items.filter((item) => item.approval?.status === "expired");
  const decided = items.filter(
    (item) =>
      item.approval?.status === "granted" ||
      item.approval?.status === "rejected",
  );
  return (
    <div className="page-sections">
      <Section
        title="Waiting for a decision"
        {...(waiting.length > 0 ? { count: waiting.length } : {})}
      >
        {waiting.length === 0 ? (
          <State kind="empty">Nothing is waiting for approval.</State>
        ) : (
          <>
            {waiting.some((item) => item.approval?.override === true) && (
              <p className="ui-section-body ui-muted">
                An override approval admits a set revision that is not eligible
                for an ordinary deploy.
              </p>
            )}
            <ApprovalTable
              items={waiting}
              caption="Waiting for a decision"
              names={names}
            />
          </>
        )}
      </Section>
      {decided.length > 0 && (
        <Section title="Recently decided">
          <ApprovalTable
            items={decided}
            caption="Recently decided approvals"
            names={names}
          />
        </Section>
      )}
      {expired.length > 0 && (
        <Section title="Expired">
          <p className="ui-section-body ui-muted">
            An approval expires when the environment&apos;s binding generation
            moves after the request; request the release again to decide it.
          </p>
          <Disclosure
            bleed="inline"
            title="Expired approvals"
            count={expired.length}
          >
            <ApprovalTable
              items={expired}
              caption="Expired approvals"
              names={names}
            />
          </Disclosure>
        </Section>
      )}
    </div>
  );
}
