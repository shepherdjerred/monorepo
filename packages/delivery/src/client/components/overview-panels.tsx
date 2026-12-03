import { useSyncExternalStore } from "react";
import { Link } from "@tanstack/react-router";
import type { GridEnvironment, GridService } from "#shared/hub/hub-contract.ts";
import {
  foldHealthy,
  requestStanding,
  standingCounts,
  type KindPanel,
  type ServiceStanding,
} from "#client/routes/overview-model.ts";
import { Revision, revisionLabel } from "./identifier.tsx";
import { Status, statusLabel } from "./status.tsx";
import { RelativeTime, Section } from "@shepherdjerred/console-ui";
import { Disclosure } from "./disclosure.tsx";

/** The shared status a standing borrows its glyph and color from. */
const STATUS_VALUE: Record<ServiceStanding, string> = {
  succeeded: "succeeded",
  failed: "failed",
  recovery_required: "failed",
  alarmed: "alarmed",
  awaiting_approval: "awaiting_approval",
  running: "running",
  queued: "queued",
  canceled: "canceled",
  not_started: "not_started",
  no_environments: "not_started",
};

/** How many of the services stand where: "12 ok", "1 awaiting approval". */
function Counts({
  label,
  services,
}: {
  label: string;
  services: GridService[];
}) {
  return (
    <ul className="overview-counts" aria-label={label}>
      {standingCounts(services).map(({ standing, count }) => (
        <li key={standing}>
          <Status
            value={STATUS_VALUE[standing]}
            label={`${String(count)} ${standing === "succeeded" ? "ok" : statusLabel(standing)}`}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * One environment as a link to its page: its name, then the accepted release
 * and when it was accepted, then, only when the newest deployment is a
 * different one, that deployment's own release and status ("r293
 * canceled"). One release's number never sits beside another's status. The
 * words of a settled status are hidden from sight only.
 */
function EnvironmentLink({ environment }: { environment: GridEnvironment }) {
  const { request } = environment;
  const newest = requestStanding(environment);
  return (
    <Link
      to="/environments/$"
      params={{ _splat: environment.id }}
      className="env-link"
    >
      <span className="env-name">{environment.name}</span>
      {request === null && (
        <Status
          value={STATUS_VALUE[newest]}
          label={statusLabel(newest)}
          hideLabel={newest === "succeeded"}
        />
      )}
      {environment.acceptedRevision !== null && (
        <>
          {/* A newer request holds the link's status, so the accepted release keeps its own. */}
          {request !== null && <Status value="succeeded" label="accepted" />}
          <span className="overview-accepted">
            <Revision revision={environment.acceptedRevision} />
            {environment.acceptedAt !== null && (
              <>
                {request === null && (
                  <span className="visually-hidden"> accepted </span>
                )}
                <RelativeTime value={environment.acceptedAt} />
              </>
            )}
          </span>
        </>
      )}
      {environment.maintenance != null && (
        <Status
          value={environment.maintenance.status}
          label={`worker retirement ${statusLabel(environment.maintenance.status)}`}
        />
      )}
      {environment.alarmedAt !== null && (
        <Status value="alarmed" label="alarm firing" />
      )}
      {request !== null && (
        <Status
          value={STATUS_VALUE[newest]}
          label={`${revisionLabel(request.revision)} ${statusLabel(newest)}`}
        />
      )}
    </Link>
  );
}

/**
 * One service: a link to its pipeline, then its environments in promotion
 * order. An arrow joins a stage to the one it promotes from.
 */
function ServiceRow({ service }: { service: GridService }) {
  return (
    <tr>
      <th scope="row" data-label="Service" data-wrap className="overview-name">
        <Link
          to="/pipelines/$serviceId"
          params={{ serviceId: service.id }}
          className="overview-service"
        >
          {service.title}
        </Link>
      </th>
      <td data-label="Environments" data-wrap>
        {service.environments.length === 0 ? (
          <span className="muted">No environments</span>
        ) : (
          <ol
            className="overview-environments"
            aria-label={`${service.title} environments`}
          >
            {service.environments.map((environment) => (
              <li key={environment.id} className="overview-environment">
                {environment.promotesFrom !== null && (
                  <span className="overview-arrow" aria-hidden="true">
                    →
                  </span>
                )}
                <EnvironmentLink environment={environment} />
              </li>
            ))}
          </ol>
        )}
      </td>
    </tr>
  );
}

/** A run of services as a table: the service, then where it runs. */
function ServiceTable({
  label,
  services,
}: {
  label: string;
  services: GridService[];
}) {
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Service</th>
            <th scope="col">Environments</th>
          </tr>
        </thead>
        <tbody>
          {services.map((service) => (
            <ServiceRow key={service.id} service={service} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where a phone's width begins: the width below which healthy services fold. */
const NARROW = "(width <= 600px)";

function subscribeNarrow(listener: () => void) {
  const query = globalThis.matchMedia(NARROW);
  query.addEventListener("change", listener);
  return () => {
    query.removeEventListener("change", listener);
  };
}

/** Whether the page is phone-width now; a server render is wide. */
function useNarrow() {
  return useSyncExternalStore(
    subscribeNarrow,
    () => globalThis.matchMedia(NARROW).matches,
    () => false,
  );
}

/**
 * A run of services. On a phone, services that need nobody fold behind a
 * closed disclosure that says how many are healthy ("All 8 healthy" when
 * nothing else is in the run) after the ones that need someone, so a screen
 * holds what matters; a wide screen shows every row. A `whole` run (a
 * catalog group) folds only when every service in it is healthy, and
 * otherwise stays open together.
 */
function ServiceRun({
  label,
  services,
  healthy,
  narrow,
  whole = false,
}: {
  label: string;
  services: GridService[];
  healthy: ReadonlySet<string>;
  narrow: boolean;
  whole?: boolean;
}) {
  if (!narrow) return <ServiceTable label={label} services={services} />;
  const { open, settled } = foldHealthy(services, healthy, whole);
  return (
    <>
      {open.length > 0 && <ServiceTable label={label} services={open} />}
      {settled.length > 0 && (
        <Disclosure
          bleed="inline"
          title={`${open.length === 0 && settled.length > 2 ? "All " : ""}${String(settled.length)} healthy`}
        >
          <ServiceTable label={label} services={settled} />
        </Disclosure>
      )}
    </>
  );
}

/**
 * One section per catalog kind. Services the catalog groups alone come first
 * in the kind's own table; each group of several follows as a nested section
 * under its own heading. A section counts the rows directly under it and each
 * group counts its own, so no service is counted twice.
 */
export function OverviewPanels({ panels }: { panels: KindPanel[] }) {
  const narrow = useNarrow();
  return (
    <>
      {panels.map((panel) => (
        <Section
          key={panel.kind}
          title={panel.title}
          actions={
            panel.ungrouped.length > 0 && (
              <Counts
                label={`${panel.title} by status`}
                services={panel.ungrouped}
              />
            )
          }
        >
          {panel.ungrouped.length > 0 && (
            <ServiceRun
              label={panel.title}
              services={panel.ungrouped}
              healthy={panel.healthy}
              narrow={narrow}
            />
          )}
          {panel.groups.map((group) => (
            <Section
              key={group.id}
              title={group.title}
              headingLevel={3}
              actions={
                <Counts
                  label={`${group.title} by status`}
                  services={group.services}
                />
              }
            >
              <ServiceRun
                label={group.title}
                services={group.services}
                healthy={panel.healthy}
                narrow={narrow}
                whole
              />
            </Section>
          ))}
        </Section>
      ))}
    </>
  );
}
