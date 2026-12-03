import { useId } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { delivery } from "./api.ts";
import { ConfirmButton } from "#client/components/confirm-dialog.tsx";
import { Fact, Facts } from "#client/components/facts.tsx";
import { Identifier } from "#client/components/identifier.tsx";
import type {
  Deployment,
  Environment,
  WorkerPoolSnapshot,
  WorkerVersion,
} from "#shared/contract.ts";
import { ErrorNotice, Notice } from "#client/components/notices.tsx";
import { DeploymentLink } from "#client/model/selection-facts.tsx";
import { Disclosure, Section, State } from "@shepherdjerred/console-ui";

function WorkerIdentity({ worker }: { worker: WorkerVersion }) {
  return (
    <>
      <strong className="mono">{worker.buildId}</strong>
      <small className="mono">{worker.image}</small>
      <small>
        Artifact {worker.artifactId} · build {worker.artifactBuildId}
      </small>
      <small>Introduced by {worker.introducedByDeploymentId}</small>
      <small>
        {worker.host.kubernetesNamespace} · {worker.host.profile}
      </small>
      {worker.host.routes.map((route) => (
        <small key={route.namespace}>
          {route.namespace} / {route.deploymentName} / {route.taskQueue}
        </small>
      ))}
    </>
  );
}

export function FrozenWorkerPool({
  snapshot,
  kind,
}: {
  snapshot: WorkerPoolSnapshot;
  kind: Deployment["kind"];
}) {
  return (
    <section aria-label="Frozen worker pool">
      <h3>Frozen worker pool</h3>
      {snapshot.workerOperation === "baseline" && (
        <Notice>
          Host-only baseline adoption independently verifies existing workers.
          It does not accept or change the full application release.
        </Notice>
      )}
      <p>
        Selected build{" "}
        <strong className="mono">{snapshot.candidateBuildId}</strong>
      </p>
      {kind === "rollback" && snapshot.restoredFromDeploymentId !== null && (
        <p>
          Restores target from {snapshot.restoredFromDeploymentId}; newer live
          hosts remain retained.
        </p>
      )}
      {snapshot.workerOperation === "retire" && (
        <Notice>
          Retirement requested for {snapshot.retiringWorkerId}. Scale to zero
          requires fresh routing and drain proof during execution.
        </Notice>
      )}
      <p className="ui-muted">
        These exact desired hosts are bound to this deployment and its approval.
        Runtime acceptance is recorded separately.
      </p>
      <div className="ui-table-scroll">
        <table className="ui-table" data-stack>
          <thead>
            <tr>
              <th scope="col">Original artifact and fixed host</th>
              <th scope="col">Desired hosts</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.versions.map((worker) => (
              <tr key={worker.id}>
                <td className="ui-inset" data-wrap>
                  <WorkerIdentity worker={worker} />
                </td>
                <td data-label="Desired hosts">
                  {worker.replicas === 0
                    ? "Zero · artifact retained"
                    : worker.buildId === snapshot.candidateBuildId
                      ? "1 · selected"
                      : "1 · retained"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Where a worker host runs, in one line: its profile, then each Temporal namespace and task queue it serves. */
function hostSummary(host: WorkerVersion["host"]) {
  return [
    host.profile,
    host.routes
      .map((route) => `${route.namespace} / ${route.taskQueue}`)
      .join(", "),
  ].join(" · ");
}

/**
 * One worker build as a compact row: its build in short form, its host in
 * one line, and behind that line every identity the row abbreviates, the
 * image digest included.
 */
function WorkerSummary({
  worker,
  id,
  summary = hostSummary(worker.host),
}: {
  worker: WorkerVersion;
  id: string;
  /** What the disclosure of its identities is labelled; its host line by default. */
  summary?: string;
}) {
  return (
    <>
      <span className="worker-build" id={id}>
        <strong>
          <Identifier value={worker.buildId} />
        </strong>
      </span>
      <Disclosure title={summary}>
        <div className="worker-provenance">
          <Facts layout="rail">
            <Fact label="Build" mono>
              {worker.buildId}
            </Fact>
            <Fact label="Image" mono>
              {worker.image}
            </Fact>
            <Fact label="Artifact" mono>
              {worker.artifactId} · build {worker.artifactBuildId}
            </Fact>
            <Fact label="Introduced by">
              <DeploymentLink id={worker.introducedByDeploymentId} />
            </Fact>
            <Fact label="Host">
              {worker.host.kubernetesNamespace} · {worker.host.profile}
            </Fact>
            <Fact label="Routes">
              {worker.host.routes.map((route) => (
                <span key={route.namespace} className="worker-route">
                  {route.namespace} / {route.deploymentName} / {route.taskQueue}
                </span>
              ))}
            </Fact>
          </Facts>
        </div>
      </Disclosure>
    </>
  );
}

function desiredHosts(worker: WorkerVersion, selected: string | undefined) {
  if (worker.replicas === 0) return "Zero · artifact retained";
  return worker.buildId === selected ? "1 · selected" : "1 · retained";
}

/** A retirement a build offers: whether it can be pressed now, and the request. */
type Retirement = { disabled: boolean; pending: boolean; request: () => void };

/** Builds that share one table row. */
export type WorkerGroup = {
  key: string;
  workers: [WorkerVersion, ...WorkerVersion[]];
};

/**
 * Worker builds as a table lists them. Builds whose rows would read the same
 * (one host, one desired-host count, no action of their own) share one row,
 * placed where the first of them appears. Builds with no desired host are
 * only retained artifacts, so they share one row whichever host they were
 * built for. A build that offers an action keeps a row of its own, so every
 * button stays beside its build.
 */
export function groupWorkers(
  workers: readonly WorkerVersion[],
  selected: string | undefined,
  actionable: (worker: WorkerVersion) => boolean,
): WorkerGroup[] {
  const groups = new Map<string, WorkerGroup>();
  for (const worker of workers) {
    const key = actionable(worker)
      ? `build:${worker.id}`
      : worker.replicas === 0
        ? "retained-artifacts"
        : `same:${hostSummary(worker.host)}:${desiredHosts(worker, selected)}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { key, workers: [worker] });
    else group.workers.push(worker);
  }
  return [...groups.values()];
}

/** One build inside a shared row: its short build, then its identities. */
function GroupedWorker({ worker }: { worker: WorkerVersion }) {
  const build = useId();
  return (
    <li>
      <WorkerSummary worker={worker} id={build} summary="Build details" />
    </li>
  );
}

/** Builds whose rows would read the same, as one row that opens to list each of them. */
function WorkerGroupRow({
  workers,
  selected,
  column,
}: {
  workers: WorkerGroup["workers"];
  selected: string | undefined;
  column: boolean;
}) {
  const [first] = workers;
  const hosts = new Set(workers.map((worker) => hostSummary(worker.host)));
  return (
    <tr>
      <td className="ui-inset" data-wrap>
        <span className="worker-build">
          <strong>{workers.length} builds</strong>
        </span>
        <Disclosure
          title={
            hosts.size === 1
              ? hostSummary(first.host)
              : `${String(hosts.size)} hosts`
          }
          count={workers.length}
        >
          <ul className="worker-group">
            {workers.map((worker) => (
              <GroupedWorker key={worker.id} worker={worker} />
            ))}
          </ul>
        </Disclosure>
      </td>
      <td data-label="Desired hosts">
        {first.replicas === 0
          ? "Zero · artifacts retained"
          : `${desiredHosts(first, selected)} each`}
      </td>
      {column && <td data-label="Retirement" />}
    </tr>
  );
}

/**
 * Worker builds as one table: identical rows grouped, and a retirement
 * column only when some build in it offers retirement.
 */
function WorkerTable({
  workers,
  selected,
  retirementOf,
}: {
  workers: readonly WorkerVersion[];
  selected: string | undefined;
  /** The retirement a build offers, or null; absent where nothing here can be retired. */
  retirementOf?: (worker: WorkerVersion) => Retirement | null;
}) {
  const retirements = new Map(
    workers.map((worker) => [worker.id, retirementOf?.(worker) ?? null]),
  );
  const column = [...retirements.values()].some((offer) => offer !== null);
  const groups = groupWorkers(
    workers,
    selected,
    (worker) => (retirements.get(worker.id) ?? null) !== null,
  );
  return (
    <div className="ui-table-scroll">
      <table className="ui-table" data-stack>
        <thead>
          <tr>
            <th scope="col" className="ui-fill">
              Original artifact and fixed host
            </th>
            <th scope="col">Desired hosts</th>
            {column && <th scope="col">Retirement</th>}
          </tr>
        </thead>
        <tbody>
          {groups.map(({ key, workers: members }) =>
            members.length === 1 ? (
              <WorkerRow
                key={key}
                worker={members[0]}
                selected={selected}
                retire={
                  column ? (retirements.get(members[0].id) ?? null) : undefined
                }
              />
            ) : (
              <WorkerGroupRow
                key={key}
                workers={members}
                selected={selected}
                column={column}
              />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

function WorkerRow({
  worker,
  selected,
  retire,
}: {
  worker: WorkerVersion;
  selected: string | undefined;
  /**
   * The retirement this row offers; null where its build cannot be retired
   * now, and undefined in a table with no retirement column.
   */
  retire: Retirement | null | undefined;
}) {
  const build = useId();
  return (
    <tr>
      <td className="ui-inset" data-wrap>
        <WorkerSummary worker={worker} id={build} />
      </td>
      <td data-label="Desired hosts">{desiredHosts(worker, selected)}</td>
      {retire !== undefined && (
        <td data-label="Retirement">
          {retire !== null && (
            <ConfirmButton
              label="Request retirement"
              title={`Retire build ${worker.buildId.slice(0, 12)}?`}
              confirmLabel="Confirm retirement request"
              danger
              describedBy={build}
              disabled={retire.disabled}
              pending={retire.pending}
              onConfirm={retire.request}
            >
              <p>
                The host keeps running until the executor verifies every route
                has drained.
              </p>
            </ConfirmButton>
          )}
        </td>
      )}
    </tr>
  );
}

export function WorkerPoolPanel({
  environment,
  deployments,
  permitted,
  onDeployment,
}: {
  environment: Environment;
  deployments: Deployment[];
  permitted: boolean;
  onDeployment: (id: string) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const pool = useQuery({
    queryKey: ["workers", environment.id],
    queryFn: () => delivery.workers(environment.id),
  });
  const retirement = useMutation({
    mutationFn: (worker: WorkerVersion) => {
      if (pool.data === undefined) throw new Error("Worker pool unavailable");
      return delivery.retireWorker(worker.id, {
        requestId: crypto.randomUUID(),
        expectedEnvironmentGeneration: pool.data.generation,
        expectedWorkerGeneration: worker.generation,
      });
    },
    onSuccess: async (deployment) => {
      await queryClient.invalidateQueries();
      await onDeployment(deployment.id);
    },
  });
  const accepted = deployments.find(
    (deployment) =>
      deployment.environmentId === environment.id &&
      deployment.status === "succeeded" &&
      deployment.kind !== "adopt-worker" &&
      deployment.versionSetRevisionId ===
        environment.acceptedVersionSetRevisionId,
  );
  const selected = accepted?.workerSnapshot?.candidateBuildId;
  const busy = deployments.some(
    (deployment) =>
      deployment.environmentId === environment.id &&
      ["running", "queued", "awaiting_approval"].includes(deployment.status),
  );
  if (pool.isPending)
    return <State kind="loading">Loading retained workers…</State>;
  if (pool.error !== null) return <ErrorNotice error={pool.error} />;
  if (pool.data.versions.length === 0) return null;
  // A build with a desired host is running. One without is only a retained
  // artifact, so it is listed out of the way.
  const hosted = pool.data.versions.filter((worker) => worker.replicas === 1);
  const unhosted = pool.data.versions.filter((worker) => worker.replicas === 0);
  return (
    <Section title="Retained workers">
      <p className="ui-section-body">
        Desired host counts preserve older executions. Retirement requests do
        not stop a host until the executor verifies every route and accepts the
        deployment.
      </p>
      {selected === undefined && (
        <Notice tone="info">
          Retirement becomes available after acceptance records a frozen worker
          pool.
        </Notice>
      )}
      {retirement.error !== null && <ErrorNotice error={retirement.error} />}
      {hosted.length === 0 ? (
        <State kind="empty">No worker build has a desired host.</State>
      ) : (
        <WorkerTable
          workers={hosted}
          selected={selected}
          retirementOf={(worker) =>
            permitted && selected !== undefined && worker.buildId !== selected
              ? {
                  disabled: busy,
                  pending: retirement.isPending,
                  request: () => {
                    retirement.mutate(worker);
                  },
                }
              : null
          }
        />
      )}
      {unhosted.length > 0 && (
        <Disclosure
          title="Retained artifacts with no desired host"
          count={unhosted.length}
        >
          <WorkerTable workers={unhosted} selected={selected} />
        </Disclosure>
      )}
    </Section>
  );
}
