import { Fragment } from "react";
import {
  ButtonLink,
  FigureStrip,
  HeaderBar,
  Section,
  State,
  type Figure,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { FlagsDrift } from "@shepherdjerred/flags/client/trpc.ts";
import {
  BoxIcon,
  FlaskConicalIcon,
  GitCompareArrowsIcon,
  RadarIcon,
  RocketIcon,
} from "lucide-react";
import { RouterLink } from "@shepherdjerred/flags/client/router.tsx";
import { useDeployments } from "@shepherdjerred/flags/client/api.ts";
import {
  deploymentPath,
  splitDeploymentId,
  stageLabel,
} from "@shepherdjerred/flags/client/model.ts";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import { comparePath, pairedStage } from "./compare-model.ts";
import {
  deploymentCounts,
  driftSeverity,
  itemCount,
  totalCounts,
  type DeploymentDrift,
} from "./drift-model.ts";
import { DriftChip } from "./drift-chip.tsx";
import { FetchLiveness } from "./usage-panel.tsx";
import { useDrift } from "./views-api.ts";

type Summary = {
  readonly id: string;
  readonly revision: number;
  readonly flagCount: number;
};

function DeploymentStageIcon({
  stage,
  className,
}: {
  readonly stage: string;
  readonly className?: string;
}): React.JSX.Element {
  switch (stage) {
    case "prod": {
      return <RocketIcon className={className} aria-hidden="true" />;
    }
    case "beta": {
      return <FlaskConicalIcon className={className} aria-hidden="true" />;
    }
    default: {
      return <BoxIcon className={className} aria-hidden="true" />;
    }
  }
}

function DeploymentRow({
  summary,
  ids,
  drift,
}: {
  readonly summary: Summary;
  readonly ids: readonly string[];
  readonly drift: ReadonlyMap<string, DeploymentDrift> | undefined;
}): React.JSX.Element {
  const { catalog, stage } = splitDeploymentId(summary.id);
  const partner = stage === "beta" ? pairedStage(ids, summary.id) : undefined;
  return (
    <tr>
      <th scope="row" data-label="Deployment">
        <RouterLink
          className="ui-row-link fl-row-link"
          href={deploymentPath(catalog, stage)}
        >
          <DeploymentStageIcon stage={stage} className="fl-icon" />
          {stageLabel(stage)}
        </RouterLink>
      </th>
      <td className="ui-num" data-label="Flags">
        {summary.flagCount}
      </td>
      <td className="ui-num" data-label="Revision">
        r{summary.revision}
      </td>
      <td data-label="Drift">
        <DriftChip entry={drift?.get(summary.id)} />
      </td>
      <td className="ui-muted" data-label="Last fetched">
        <FetchLiveness deployment={summary.id} compact />
      </td>
      <td data-label="Compare">
        {partner === undefined ? null : (
          <RouterLink href={comparePath(summary.id, partner)}>
            Compare with {stageLabel(splitDeploymentId(partner).stage)}
          </RouterLink>
        )}
      </td>
    </tr>
  );
}

function Catalogs({
  list,
  drift,
}: {
  readonly list: readonly Summary[];
  readonly drift: FlagsDrift | undefined;
}) {
  const ids = list.map((deployment) => deployment.id);
  const flagTotal = list.reduce((sum, entry) => sum + entry.flagCount, 0);
  const byCatalog = new Map<string, Summary[]>();
  for (const deployment of list.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const { catalog } = splitDeploymentId(deployment.id);
    byCatalog.set(catalog, [...(byCatalog.get(catalog) ?? []), deployment]);
  }
  const driftById =
    drift === undefined
      ? undefined
      : new Map(drift.deployments.map((entry) => [entry.id, entry]));
  const drifted =
    drift?.deployments.filter(
      (entry) => itemCount(deploymentCounts(entry)) > 0,
    ) ?? [];
  const totals: Figure[] = [
    { label: "Deployments", value: list.length },
    { label: "Flags", value: flagTotal },
    drift === undefined
      ? { label: "Drifted deployments", value: "—" }
      : {
          label: "Drifted deployments",
          value: drifted.length,
          severity: driftSeverity(totalCounts(drift.deployments)),
        },
  ];
  return (
    <>
      <FigureStrip label="Totals" figures={totals} />
      <Section title="Catalogs" count={byCatalog.size}>
        <div className="ui-table-scroll">
          <table className="ui-table" data-stack="">
            <caption className="ui-sr-only">Deployments by catalog</caption>
            <thead>
              <tr>
                <th scope="col">Deployment</th>
                <th scope="col" className="ui-num">
                  Flags
                </th>
                <th scope="col" className="ui-num">
                  Revision
                </th>
                <th scope="col">Drift</th>
                <th scope="col">Last fetched</th>
                <th scope="col">Compare</th>
              </tr>
            </thead>
            <tbody>
              {[...byCatalog.entries()].map(([catalog, entries]) => (
                <Fragment key={catalog}>
                  <tr className="ui-table-group">
                    <th scope="colgroup" colSpan={6} className="ui-mono">
                      {catalog}
                    </th>
                  </tr>
                  {entries.map((summary) => (
                    <DeploymentRow
                      key={summary.id}
                      summary={summary}
                      ids={ids}
                      drift={driftById}
                    />
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

/** The landing page: totals, then each catalog's stages in one table. */
export function HomePage(): React.JSX.Element {
  const deployments = useDeployments();
  const drift = useDrift();
  const driftValue = Loaded.fromQuery(drift);
  return (
    <main id="main">
      <HeaderBar
        title="Deployments"
        meta="Live flag documents for every first-party deployment"
        actions={
          <>
            <ButtonLink render={<RouterLink href="/compare" />}>
              <GitCompareArrowsIcon aria-hidden="true" />
              Compare
            </ButtonLink>
            <ButtonLink render={<RouterLink href="/drift" />}>
              <RadarIcon aria-hidden="true" />
              Drift
            </ButtonLink>
          </>
        }
      />
      <LoadingBlock
        values={{ deployments: Loaded.fromQuery(deployments) }}
        fallback={<State kind="loading">Loading deployments…</State>}
        renderError={(errors) => (
          <FlagsReadFailure
            label="Deployments failed to load."
            errors={errors}
            onRetry={() => {
              void deployments.refetch();
            }}
          />
        )}
      >
        {({ deployments: list }, meta) => (
          <>
            {(meta.errors.length > 0 || driftValue.status === "degraded") && (
              <FlagsRefreshNotice />
            )}
            {driftValue.status === "error" && (
              <FlagsReadFailure
                label="Drift totals failed to load."
                errors={driftValue.errors}
                onRetry={() => {
                  void drift.refetch();
                }}
              />
            )}
            <Catalogs
              list={list}
              drift={Loaded.getOrElse(driftValue, undefined)}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
