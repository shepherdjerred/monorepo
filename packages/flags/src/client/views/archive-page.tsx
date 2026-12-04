import { useState } from "react";
import { RouterLink } from "@shepherdjerred/flags/client/router.tsx";
import {
  Banner,
  Button,
  CodeBlock,
  ExactTime,
  FigureStrip,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { FlagsArchive } from "@shepherdjerred/flags/client/trpc.ts";
import { useArchive } from "@shepherdjerred/flags/client/management-api.ts";
import {
  deploymentPath,
  splitDeploymentId,
} from "@shepherdjerred/flags/client/model.ts";
import { HistoryPanel } from "./history-panel.tsx";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import { actorLabel, actorTitle, finalText } from "./history-model.ts";

type ArchivedDeployment = FlagsArchive["deployments"][number];
type ArchivedFlag = ArchivedDeployment["flags"][number];

/** Retired flags across every deployment, for the sidebar count. */
export function archivedCount(archive: FlagsArchive): number {
  return archive.deployments.reduce(
    (total, deployment) => total + deployment.flags.length,
    0,
  );
}

function Retirement({ flag }: { readonly flag: ArchivedFlag }) {
  if (flag.basis === "declared-retired") {
    return (
      <p className="ui-muted fl-pad">
        Retired before audit; final value not recorded.
      </p>
    );
  }
  return (
    <>
      <p className="ui-muted fl-pad">
        Retired{" "}
        {flag.retiredAt === null ? null : (
          <ExactTime value={flag.retiredAt} year />
        )}
        {flag.retiredBy === null ? null : (
          <>
            {" by "}
            <span className="ui-mono" title={actorTitle(flag.retiredBy)}>
              {actorLabel(flag.retiredBy)}
            </span>
          </>
        )}
        {flag.revision === null ? null : ` · rev ${String(flag.revision)}`}
      </p>
      <CodeBlock
        code={finalText(flag.final)}
        label={`${flag.key} final value`}
        wrap
      />
    </>
  );
}

/**
 * One retired key; its history (served although the key is gone) opens inline.
 * A key retired before audit has no recorded history, so it offers none.
 */
function ArchivedRow({
  id,
  flag,
}: {
  readonly id: string;
  readonly flag: ArchivedFlag;
}): React.JSX.Element {
  const [showHistory, setShowHistory] = useState(false);
  const { catalog, stage } = splitDeploymentId(id);
  return (
    <li className="fl-drift-item" data-archived={flag.key}>
      <div className="fl-drift-row fl-pad">
        <span className="ui-mono" data-archived-key="">
          {flag.key}
        </span>
        {flag.basis === "declared-retired" ? null : (
          <Button
            type="button"
            aria-expanded={showHistory}
            onClick={() => {
              setShowHistory(!showHistory);
            }}
          >
            {showHistory ? "Hide history" : "History"}
          </Button>
        )}
      </div>
      <Retirement flag={flag} />
      {showHistory ? (
        <HistoryPanel catalog={catalog} stage={stage} flagKey={flag.key} />
      ) : null}
    </li>
  );
}

function DeploymentArchive({
  deployment,
}: {
  readonly deployment: ArchivedDeployment;
}): React.JSX.Element {
  const { catalog, stage } = splitDeploymentId(deployment.id);
  return (
    <Section
      title={
        <RouterLink href={deploymentPath(catalog, stage)}>
          {deployment.id}
        </RouterLink>
      }
      count={`${String(deployment.flags.length)} retired`}
    >
      <ul className="fl-drift-items">
        {deployment.flags.map((flag) => (
          <ArchivedRow key={flag.key} id={deployment.id} flag={flag} />
        ))}
      </ul>
    </Section>
  );
}

const RESTORE_HINT =
  "To restore, re-declare the key in managed-flag-inventory.json and remove it from retired-flag-declarations.ts; the inventory sync re-creates it, then restore an old value from its history.";

/** `/archive`: flags retired from each deployment, read-only. */
export function ArchivePage(): React.JSX.Element {
  const archive = useArchive();
  return (
    <main id="main">
      <HeaderBar
        title="Archived"
        meta="Flags retired from a deployment, with their last value and history. Read-only."
      />
      <LoadingBlock
        values={{ archive: Loaded.fromQuery(archive) }}
        fallback={<State kind="loading">Loading the archive…</State>}
        renderError={(errors) => (
          <FlagsReadFailure
            label="The archive failed to load."
            errors={errors}
            onRetry={() => {
              void archive.refetch();
            }}
          />
        )}
      >
        {({ archive: data }, meta) => (
          <>
            {meta.errors.length > 0 && <FlagsRefreshNotice />}
            <ArchiveContents data={data} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}

function ArchiveContents({ data }: { readonly data: FlagsArchive }) {
  const deployments = data.deployments;
  const unrecorded = deployments.reduce(
    (total, deployment) =>
      total +
      deployment.flags.filter((flag) => flag.basis === "declared-retired")
        .length,
    0,
  );
  return (
    <>
      <FigureStrip
        label="Archive summary"
        figures={[
          { label: "Retired flags", value: archivedCount(data) },
          { label: "Deployments", value: deployments.length },
          { label: "Retired before audit", value: unrecorded },
        ]}
      />
      <div data-restore-hint="">
        <Banner severity="info">{RESTORE_HINT}</Banner>
      </div>
      {deployments.length === 0 ? (
        <State kind="empty">No flags have been retired.</State>
      ) : (
        deployments.map((deployment) => (
          <DeploymentArchive key={deployment.id} deployment={deployment} />
        ))
      )}
    </>
  );
}
