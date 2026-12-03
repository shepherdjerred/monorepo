import {
  Button,
  ButtonLink,
  DescriptionList,
  FigureStrip,
  FilterBar,
  HeaderBar,
  Section,
  Select,
  State,
  StatusGlyph,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ArrowLeftRightIcon, ExternalLinkIcon } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import {
  useDeployments,
  type DeploymentDocument,
} from "@shepherdjerred/flags/client/api.ts";
import { FlagStateCell } from "@shepherdjerred/flags/client/flag-table.tsx";
import {
  FlagsReadFailure,
  FlagsRefreshNotice,
} from "@shepherdjerred/flags/client/query-state.tsx";
import {
  flagPath,
  flagText,
  splitDeploymentId,
  stageLabel,
  withQuery,
} from "@shepherdjerred/flags/client/model.ts";
import {
  COMPARE_STATUS_SEVERITY,
  comparePair,
  countRows,
  diffDocuments,
  statusLabel,
  visibleRows,
  type CompareRow,
} from "./compare-model.ts";
import { FlagDiff } from "./flag-diff.tsx";
import { useDocuments } from "./views-api.ts";

/**
 * Short names for the two sides: stage labels ("Beta", "Prod") when both are
 * stages of one catalog, the full ids otherwise.
 */
export function sideNames(
  left: string,
  right: string,
): { readonly left: string; readonly right: string } {
  const leftRoute = splitDeploymentId(left);
  const rightRoute = splitDeploymentId(right);
  return leftRoute.catalog === rightRoute.catalog &&
    leftRoute.stage !== rightRoute.stage
    ? { left: stageLabel(leftRoute.stage), right: stageLabel(rightRoute.stage) }
    : { left, right };
}

function DeploymentSelect({
  label,
  ids,
  value,
  onChange,
}: {
  readonly label: string;
  readonly ids: readonly string[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}): React.JSX.Element {
  return (
    <>
      <span className="ui-muted" aria-hidden="true">
        {label}
      </span>
      <Select
        label={`${label} deployment`}
        value={value}
        onValueChange={onChange}
        options={ids.map((id) => ({ value: id, label: id }))}
      />
    </>
  );
}

function StateCell({
  flag,
}: {
  readonly flag: CompareRow["left"];
}): React.JSX.Element {
  return flag === undefined ? (
    <span className="ui-muted" aria-label="absent">
      —
    </span>
  ) : (
    <FlagStateCell flag={flag} />
  );
}

function OpenLink({
  id,
  flagKey,
}: {
  readonly id: string;
  readonly flagKey: string;
}): React.JSX.Element {
  const { catalog, stage } = splitDeploymentId(id);
  return (
    <ButtonLink render={<Link to={flagPath(catalog, stage, flagKey)} />}>
      <ExternalLinkIcon aria-hidden="true" />
      Edit in {id}
    </ButtonLink>
  );
}

function CompareDetail({
  row,
  flagKey,
  left,
  right,
  names,
}: {
  readonly row: CompareRow | undefined;
  readonly flagKey: string | undefined;
  readonly left: string;
  readonly right: string;
  readonly names: { readonly left: string; readonly right: string };
}): React.JSX.Element {
  if (flagKey === undefined) {
    return (
      <div className="fl-cmp-detail fl-cmp-placeholder">
        <State kind="empty">Select a flag to compare.</State>
      </div>
    );
  }
  if (row === undefined) {
    return (
      <div className="fl-cmp-detail">
        <State kind="error">
          Neither {left} nor {right} has a flag {flagKey}.
        </State>
      </div>
    );
  }
  return (
    <div className="fl-cmp-detail">
      <Section title={<span className="ui-mono">{row.key}</span>}>
        <DescriptionList
          label="Comparison"
          layout="rail"
          items={[
            {
              label: "Status",
              value: (
                <StatusGlyph
                  severity={COMPARE_STATUS_SEVERITY[row.status]}
                  label={statusLabel(row.status, names.left, names.right)}
                />
              ),
            },
          ]}
        />
        <div className="fl-cmp-detail-body">
          <FlagDiff
            left={row.left === undefined ? "" : flagText(row.left)}
            right={row.right === undefined ? "" : flagText(row.right)}
            leftLabel={left}
            rightLabel={right}
          />
          <div className="fl-actions">
            {row.left === undefined ? null : (
              <OpenLink id={left} flagKey={row.key} />
            )}
            {row.right === undefined ? null : (
              <OpenLink id={right} flagKey={row.key} />
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}

type Pair = { readonly left: string; readonly right: string };

function CompareTable({
  rows,
  pair,
  names,
  flagKey,
  linkTo,
}: {
  readonly rows: readonly CompareRow[];
  readonly pair: Pair;
  readonly names: Pair;
  readonly flagKey: string | undefined;
  readonly linkTo: (key: string) => string;
}): React.JSX.Element {
  return (
    <div
      className="ui-table-scroll"
      tabIndex={0}
      role="region"
      aria-label={`${pair.left} against ${pair.right}`}
    >
      <table className="ui-table fl-table" data-stack="">
        <thead>
          <tr>
            <th scope="col">Flag</th>
            <th scope="col">{names.left}</th>
            <th scope="col">{names.right}</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const current = row.key === flagKey;
            return (
              <tr key={row.key} data-current={current ? "" : undefined}>
                <th scope="row" data-label="Flag">
                  <Link
                    className="ui-row-link"
                    to={linkTo(row.key)}
                    aria-current={current ? "page" : undefined}
                  >
                    {row.key}
                  </Link>
                </th>
                <td data-label={names.left}>
                  <StateCell flag={row.left} />
                </td>
                <td data-label={names.right}>
                  <StateCell flag={row.right} />
                </td>
                <td data-label="Status">
                  <StatusGlyph
                    severity={COMPARE_STATUS_SEVERITY[row.status]}
                    label={statusLabel(row.status, names.left, names.right)}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The summary, the filtered table and the selected flag's diff. */
function CompareResults({
  pair,
  left,
  right,
}: {
  readonly pair: Pair;
  readonly left: DeploymentDocument;
  readonly right: DeploymentDocument;
}): React.JSX.Element {
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const showSame = params.get("same") === "1";
  const flagKey = params.get("key") ?? undefined;
  const names = sideNames(pair.left, pair.right);
  const rows = diffDocuments(left, right);
  const counts = countRows(rows);
  const shown = visibleRows(rows, { showSame, query });
  const linkTo = (key: string): string => {
    const next = new URLSearchParams(params);
    next.set("left", pair.left);
    next.set("right", pair.right);
    next.set("key", key);
    return `?${next.toString()}`;
  };
  return (
    <>
      <FigureStrip
        label="Comparison summary"
        figures={[
          {
            label: "Differ",
            value: counts.differs,
            severity: counts.differs === 0 ? "ok" : "warning",
          },
          {
            label: `Only in ${names.left}`,
            value: counts["only-left"],
            severity: counts["only-left"] === 0 ? "ok" : "info",
          },
          {
            label: `Only in ${names.right}`,
            value: counts["only-right"],
            severity: counts["only-right"] === 0 ? "ok" : "info",
          },
          { label: "Identical", value: counts.same, severity: "ok" },
        ]}
      />
      <div
        className="fl-cmp-body"
        data-flag={flagKey === undefined ? undefined : ""}
      >
        <Section title="Compared flags">
          <FilterBar
            search={{
              label: "Search",
              value: query,
              placeholder: "Filter flags by key",
              onChange: (next) => {
                setParams((current) => withQuery(current, next), {
                  replace: true,
                });
              },
            }}
            filters={
              <Tabs
                label="Show"
                value={showSame ? "all" : "differences"}
                options={[
                  {
                    value: "differences",
                    label: "Differences",
                    count: rows.length - counts.same,
                  },
                  { value: "all", label: "All", count: rows.length },
                ]}
                onChange={(next) => {
                  const updated = new URLSearchParams(params);
                  if (next === "all") updated.set("same", "1");
                  else updated.delete("same");
                  setParams(updated, { replace: true });
                }}
              />
            }
            count={{
              shown: shown.length,
              total: rows.length,
              noun: { one: "flag", other: "flags" },
            }}
          />
          {shown.length === 0 ? (
            <State kind="empty">
              {query.trim().length > 0
                ? `No flags match “${query.trim()}”.`
                : "Every flag is identical."}
            </State>
          ) : (
            <CompareTable
              rows={shown}
              pair={pair}
              names={names}
              flagKey={flagKey}
              linkTo={linkTo}
            />
          )}
        </Section>
        <CompareDetail
          row={rows.find((row) => row.key === flagKey)}
          flagKey={flagKey}
          left={pair.left}
          right={pair.right}
          names={names}
        />
      </div>
    </>
  );
}

/** Loads both documents and shows their comparison, or why it cannot. */
function CompareDocuments({ pair }: { readonly pair: Pair }) {
  const [left, right] = useDocuments([pair.left, pair.right]);
  if (left === undefined || right === undefined) {
    throw new Error("Flag comparison requires two query results");
  }
  return (
    <LoadingBlock
      values={{ left: Loaded.fromQuery(left), right: Loaded.fromQuery(right) }}
      fallback={<State kind="loading">Loading flags…</State>}
      renderError={(errors) => (
        <FlagsReadFailure
          label="Comparison failed to load."
          errors={errors}
          onRetry={() => {
            void Promise.all([left.refetch(), right.refetch()]);
          }}
        />
      )}
    >
      {(documents, meta) => (
        <>
          {meta.errors.length > 0 && <FlagsRefreshNotice />}
          <CompareResults pair={pair} {...documents} />
        </>
      )}
    </LoadingBlock>
  );
}

/** Two deployments side by side: which flags differ, and how. */
export function ComparePage(): React.JSX.Element {
  const deployments = useDeployments();
  const [params, setParams] = useSearchParams();
  const selection = Loaded.map(Loaded.fromQuery(deployments), (list) => {
    const ids = list.map((deployment) => deployment.id);
    return {
      ids,
      pair: comparePair(ids, {
        left: params.get("left"),
        right: params.get("right"),
      }),
    };
  });
  const pair = Loaded.getOrElse(selection, undefined)?.pair;

  function choose(next: Pair): void {
    const updated = new URLSearchParams(params);
    updated.set("left", next.left);
    updated.set("right", next.right);
    setParams(updated);
  }

  return (
    <main id="main">
      <HeaderBar
        title="Compare"
        meta={
          pair === undefined
            ? "Two deployments side by side"
            : `${pair.left} against ${pair.right}`
        }
        actions={
          pair === undefined ? undefined : (
            <Button
              onClick={() => {
                choose({ left: pair.right, right: pair.left });
              }}
            >
              <ArrowLeftRightIcon aria-hidden="true" />
              Swap sides
            </Button>
          )
        }
      />
      <LoadingBlock
        values={{ selection }}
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
        {({ selection: { ids, pair: chosen } }, meta) =>
          chosen === undefined ? (
            <State kind="empty">
              Comparing needs at least two deployments.
            </State>
          ) : (
            <>
              {meta.errors.length > 0 && <FlagsRefreshNotice />}
              <div className="ui-toolbar">
                <DeploymentSelect
                  label="Left"
                  ids={ids}
                  value={chosen.left}
                  onChange={(id) => {
                    choose({ left: id, right: chosen.right });
                  }}
                />
                <span className="ui-muted" aria-hidden="true">
                  vs
                </span>
                <DeploymentSelect
                  label="Right"
                  ids={ids}
                  value={chosen.right}
                  onChange={(id) => {
                    choose({ left: chosen.left, right: id });
                  }}
                />
              </div>
              <CompareDocuments pair={chosen} />
            </>
          )
        }
      </LoadingBlock>
    </main>
  );
}
