import { useCallback } from "react";
import {
  deploymentPath,
  flagPath,
  flagText,
  listState,
  splitDeploymentId,
} from "@shepherdjerred/flags/client/model.ts";
import {
  Button,
  CodeBlock,
  FigureStrip,
  HeaderBar,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import { RefreshCwIcon } from "lucide-react";
import { RouterLink, useHash } from "@shepherdjerred/flags/client/router.tsx";
import {
  DRIFT_CATEGORIES,
  DRIFT_HINT,
  DRIFT_LABEL,
  DRIFT_SEVERITY,
  deploymentCounts,
  driftSeverity,
  itemCount,
  remedy,
  totalCounts,
  worstFirst,
  type DeploymentDrift,
  type DriftCategory,
} from "./drift-model.ts";
import { FlagsPolish } from "@shepherdjerred/flags/client/polish.tsx";
import { FlagDiff } from "./flag-diff.tsx";
import { useDrift } from "./views-api.ts";

function FlagLink({
  id,
  flagKey,
}: {
  readonly id: string;
  readonly flagKey: string;
}): React.JSX.Element {
  const { catalog, stage } = splitDeploymentId(id);
  return (
    <RouterLink
      className="ui-mono fl-drift-key"
      href={flagPath(catalog, stage, flagKey)}
    >
      {flagKey}
    </RouterLink>
  );
}

function Items({
  category,
  entry,
}: {
  readonly category: DriftCategory;
  readonly entry: DeploymentDrift;
}): React.JSX.Element {
  switch (category) {
    case "invalid": {
      return (
        <ul className="fl-drift-items">
          {entry.invalid.map((item) => (
            <li key={item.key} className="fl-drift-item">
              <div className="fl-pad">
                <FlagLink id={entry.id} flagKey={item.key} />
              </div>
              <CodeBlock
                code={JSON.stringify(item.value)}
                label={`${item.key} value`}
                wrap
              />
              <ul className="fl-drift-issues">
                {item.issues.map((issue) => (
                  <li key={`${issue.path}:${issue.message}`}>
                    {issue.path === "" ? null : (
                      <span className="ui-mono">{issue.path}: </span>
                    )}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      );
    }
    case "drift": {
      return (
        <ul className="fl-drift-items">
          {entry.drift.map((item) => (
            <li key={item.key} className="fl-drift-item">
              <div className="fl-pad">
                <FlagLink id={entry.id} flagKey={item.key} />
              </div>
              <div className="fl-pad">
                <FlagDiff
                  left={flagText(item.declared)}
                  right={flagText(item.live)}
                  leftLabel="Declared (inventory)"
                  rightLabel="Live (Flags)"
                />
              </div>
            </li>
          ))}
        </ul>
      );
    }
    case "missing": {
      return (
        <ul className="fl-drift-items">
          {entry.missing.map((flag) => (
            <li key={flag.key} className="fl-drift-item fl-drift-row fl-pad">
              <span className="ui-mono fl-drift-key">{flag.key}</span>
              <span className="ui-muted">
                declared {flag.type} · {listState(flag)}
              </span>
            </li>
          ))}
        </ul>
      );
    }
    case "extra": {
      return (
        <ul className="fl-drift-items">
          {entry.extra.map((key) => (
            <li key={key} className="fl-drift-item fl-drift-row fl-pad">
              <FlagLink id={entry.id} flagKey={key} />
            </li>
          ))}
        </ul>
      );
    }
  }
}

function Remedy({
  category,
  entry,
}: {
  readonly category: DriftCategory;
  readonly entry: DeploymentDrift;
}): React.JSX.Element {
  const fix = remedy(category, entry, globalThis.location.origin);
  return (
    <div className="fl-remedy">
      <p className="ui-muted fl-pad">{fix.summary}</p>
      {fix.commands.length === 0 ? null : (
        <CodeBlock
          code={fix.commands.join("\n")}
          label={`Fix for ${DRIFT_LABEL[category]}`}
        />
      )}
    </div>
  );
}

function DeploymentSection({
  entry,
}: {
  readonly entry: DeploymentDrift;
}): React.JSX.Element {
  const counts = deploymentCounts(entry);
  const { catalog, stage } = splitDeploymentId(entry.id);
  return (
    <Section
      id={entry.id}
      title={
        <RouterLink href={deploymentPath(catalog, stage)}>
          {entry.id}
        </RouterLink>
      }
      actions={
        <>
          <span className="ui-muted">Revision {entry.revision}</span>
          <StatusGlyph
            severity={driftSeverity(counts)}
            label={`${String(itemCount(counts))} drift`}
          />
        </>
      }
    >
      {DRIFT_CATEGORIES.filter((category) => counts[category] > 0).map(
        (category) => (
          <div key={category} className="fl-drift-category">
            <h3 className="fl-drift-category-title fl-pad">
              <StatusGlyph
                severity={DRIFT_SEVERITY[category]}
                label={`${DRIFT_LABEL[category]} ${String(counts[category])}`}
              />
              <span className="ui-muted">{DRIFT_HINT[category]}</span>
            </h3>
            <Items category={category} entry={entry} />
            <Remedy category={category} entry={entry} />
          </div>
        ),
      )}
    </Section>
  );
}

/**
 * The ref callback for the sections: it scrolls to `#<deployment id>` when the
 * sections mount, which is once the report they name has loaded.
 */
function useHashScroll(): (element: HTMLElement | null) => void {
  const hash = useHash();
  return useCallback(
    (element: HTMLElement | null) => {
      if (element === null || hash.length === 0) return;
      element.ownerDocument
        .querySelector(`#${CSS.escape(hash)}`)
        ?.scrollIntoView({ block: "start" });
    },
    [hash],
  );
}

/** Every live document compared with the repository's flag inventory. */
export function DriftPage(): React.JSX.Element {
  const drift = useDrift();
  const state = Loaded.fromQuery(drift);
  const scrollToHash = useHashScroll();
  const { map: mapLoaded } = Loaded;
  const totals = Loaded.getOrElse(
    mapLoaded(state, (report) => totalCounts(report.deployments)),
    undefined,
  );
  function refresh() {
    void drift.refetch();
  }
  return (
    <main id="main">
      <HeaderBar
        title="Drift"
        meta="Live Flags documents compared with managed-flag-inventory.json"
        actions={
          <>
            {totals === undefined ? null : (
              <StatusGlyph
                severity={driftSeverity(totals)}
                label={
                  itemCount(totals) === 0
                    ? "In sync"
                    : `${String(itemCount(totals))} drifted`
                }
              />
            )}
            <Button disabled={state.fetching} onClick={refresh}>
              <RefreshCwIcon aria-hidden="true" />
              Refresh
            </Button>
          </>
        }
      />
      <LoadingBlock
        values={{ report: state }}
        fallback={
          <State kind="loading">
            Comparing deployments with the inventory…
          </State>
        }
        renderError={(errors) => (
          <FlagsReadFailure
            label="The drift report failed:"
            errors={errors}
            onRetry={refresh}
          />
        )}
      >
        {({ report: { deployments } }, meta) => (
          <>
            {meta.errors.length > 0 && <FlagsRefreshNotice />}
            <DriftSections
              deployments={deployments}
              scrollToHash={scrollToHash}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}

function DriftSections({
  deployments,
  scrollToHash,
}: {
  readonly deployments: readonly DeploymentDrift[];
  readonly scrollToHash: (element: HTMLElement | null) => void;
}) {
  const totals = totalCounts(deployments);
  const dirty = worstFirst(
    deployments.filter((entry) => itemCount(deploymentCounts(entry)) > 0),
  );
  const clean = deployments.filter(
    (entry) => itemCount(deploymentCounts(entry)) === 0,
  );
  return (
    <>
      <FigureStrip
        label="Drift totals"
        figures={DRIFT_CATEGORIES.map((category) => ({
          label: DRIFT_LABEL[category],
          value: totals[category],
          severity: totals[category] === 0 ? "ok" : DRIFT_SEVERITY[category],
        }))}
      />
      <FlagsPolish.CliCommandStrip
        label="Drift CLI commands"
        commands={[
          { label: "Drift check", command: "toolkit flags diff" },
          {
            label: "Apply reviewed batch",
            command: "toolkit flags apply --file reviewed.json",
          },
        ]}
        note="toolkit flags diff exits 1 while anything drifts. The flag-inventory-sync schedule reconciles missing and retired keys every two minutes."
      />
      <div ref={scrollToHash}>
        {dirty.map((entry) => (
          <DeploymentSection key={entry.id} entry={entry} />
        ))}
        {clean.length === 0 ? null : (
          <Section
            title="In sync"
            actions={<StatusGlyph severity="ok" label={String(clean.length)} />}
          >
            <ul className="fl-clean fl-pad">
              {clean.map((entry) => {
                const { catalog, stage } = splitDeploymentId(entry.id);
                return (
                  <li key={entry.id} id={entry.id}>
                    <RouterLink href={deploymentPath(catalog, stage)}>
                      {entry.id}
                    </RouterLink>
                  </li>
                );
              })}
            </ul>
          </Section>
        )}
      </div>
    </>
  );
}
