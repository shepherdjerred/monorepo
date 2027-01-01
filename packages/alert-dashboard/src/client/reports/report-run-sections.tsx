import {
  Button,
  DataTable,
  type DataTableColumn,
  Section,
  StatusGlyph,
  Chip,
  Tabs,
} from "@shepherdjerred/console-ui";
import { toneProps } from "#client/visuals/pill.ts";
import type {
  ReportCheckV1,
  ReportEnvelopeV1,
  ReportFindingV1,
  ReportRemediationV1,
} from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo, useState } from "react";

import {
  type FindingStateFilter,
  type FindingSeverityFilter,
  FINDING_STATES,
  FINDING_SEVERITIES,
  normalizedFindingState,
  findingSeverityToOps,
} from "./report-finding-filters.ts";

function RemediationHeader({
  rem,
}: {
  readonly rem: ReportRemediationV1 | undefined;
}): React.JSX.Element {
  return (
    <div className="rep-remediation-head">
      <div className="eng-pill-row">
        <h2 className="rep-panel-title">Remediation &amp; next steps</h2>
        {rem === undefined ? null : (
          <>
            <Chip severity="info">{rem.outcome}</Chip>
            {rem.autoMergeEnabled === undefined ? null : (
              <Chip {...toneProps(rem.autoMergeEnabled ? "ok" : "warning")}>
                {rem.autoMergeEnabled
                  ? "Auto-merge enabled"
                  : "Awaiting human review"}
              </Chip>
            )}
          </>
        )}
      </div>

      {rem?.prUrl === undefined ? null : (
        <a
          className="eng-ext-link"
          href={rem.prUrl}
          target="_blank"
          rel="noreferrer"
        >
          {rem.autoMergeEnabled === true
            ? "View auto-merge PR"
            : "Review pull request"}
          <ExternalLinkIcon aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function RemediationMetaBlock({
  rem,
}: {
  readonly rem: ReportRemediationV1;
}): React.JSX.Element {
  const entries: [string, string][] = [];
  if (rem.branchName !== undefined) entries.push(["Branch", rem.branchName]);
  if (rem.commitSha !== undefined)
    entries.push(["Remediation commit", rem.commitSha.slice(0, 12)]);
  if (rem.resolvedCount !== undefined)
    entries.push(["Resolved", String(rem.resolvedCount)]);
  if (rem.unresolvedCount !== undefined)
    entries.push(["Unresolved", String(rem.unresolvedCount)]);

  return (
    <>
      {rem.summary === undefined ? null : (
        <p className="rep-finding-detail">{rem.summary}</p>
      )}
      {entries.length === 0 ? null : (
        <dl className="rep-meta-grid">
          {entries.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="mono">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {rem.changedFiles.length === 0 ? null : (
        <div className="eng-pill-row">
          <span className="rep-cell-sub">Changed files:</span>
          {rem.changedFiles.map((file) => (
            <Chip key={file}>
              <code className="ui-mono">{file}</code>
            </Chip>
          ))}
        </div>
      )}
    </>
  );
}

export function RemediationBanner({
  report,
}: {
  readonly report: ReportEnvelopeV1;
}): React.JSX.Element | null {
  const rem = report.remediation;
  const hasActions = report.actions.length > 0;
  const hasRetirement = report.retirementRecommendation !== undefined;
  if (rem === undefined && !hasActions && !hasRetirement) {
    return null;
  }

  const awaitingReview =
    rem?.autoMergeEnabled === false ||
    hasActions ||
    report.verdict === "attention";

  return (
    <section
      className={`rep-remediation-callout${awaitingReview ? " rep-remediation-callout-review" : ""}`}
      aria-label="Remediation and next steps"
    >
      <RemediationHeader rem={rem} />
      {rem === undefined ? null : <RemediationMetaBlock rem={rem} />}
      {report.retirementRecommendation === undefined ? null : (
        <p className="rep-finding-detail">
          <strong>Retirement recommendation:</strong>{" "}
          {report.retirementRecommendation}
        </p>
      )}
      {hasActions ? (
        <ul className="rep-remediation-list">
          {report.actions.map((action) => (
            <li key={action}>{action}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function SynthesisPanel({
  report,
}: {
  readonly report: ReportEnvelopeV1;
}): React.JSX.Element | null {
  if (report.synthesis === undefined && report.limitations.length === 0) {
    return null;
  }
  return (
    <Section title="Synthesis &amp; coverage boundaries">
      <div className="rep-section-body">
        {report.synthesis === undefined ? null : (
          <p className="rep-finding-detail">{report.synthesis}</p>
        )}
        {report.limitations.length === 0 ? null : (
          <div>
            <h3 className="rep-sub-heading">Not covered / limitations</h3>
            <ul className="rep-remediation-list">
              {report.limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function ReceiptChips(p: {
  readonly ids: readonly string[];
  readonly onSelectReceipt: (id: string) => void;
}): React.JSX.Element | null {
  if (p.ids.length === 0) return null;
  return (
    <div className="eng-pill-row">
      {p.ids.map((id) => (
        <a
          key={id}
          href={`#receipt-${id}`}
          className="rep-receipt-chip mono"
          onClick={() => {
            p.onSelectReceipt(id);
          }}
        >
          #{id}
        </a>
      ))}
    </div>
  );
}

export function FindingsExplorer(p: {
  readonly findings: readonly ReportFindingV1[];
  readonly onSelectReceipt: (id: string) => void;
}): React.JSX.Element {
  const { findings, onSelectReceipt } = p;
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(50);
  const needle = search.toLowerCase().trim();
  const [stateFilter, setStateFilter] = useState<FindingStateFilter>("all");
  const [sevFilter, setSevFilter] = useState<FindingSeverityFilter>("all");

  const filtered = useMemo(
    () =>
      findings.filter((f) => {
        if (
          needle !== "" &&
          ![f.summary, f.detail, f.section].some(
            (value) => value?.toLowerCase().includes(needle) === true,
          )
        )
          return false;
        if (stateFilter !== "all" && normalizedFindingState(f) !== stateFilter)
          return false;
        if (sevFilter !== "all" && f.severity !== sevFilter) return false;
        return true;
      }),
    [findings, needle, sevFilter, stateFilter],
  );

  return (
    <Section
      title="Findings"
      count={`${String(filtered.length)} / ${String(findings.length)}`}
    >
      {findings.length === 0 ? null : (
        <div className="ui-toolbar">
          <input
            className="ui-input"
            type="search"
            aria-label="Search report findings"
            placeholder="Search report findings"
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setLimit(50);
            }}
          />
          <div className="tabs-scroll">
            <Tabs
              label="Filter findings by state"
              value={stateFilter}
              onChange={setStateFilter}
              options={FINDING_STATES.map((opt) => ({
                value: opt.id,
                label: opt.label,
              }))}
            />
          </div>
          <div className="tabs-scroll">
            <Tabs
              label="Filter findings by severity"
              value={sevFilter}
              onChange={setSevFilter}
              options={FINDING_SEVERITIES.map((opt) => ({
                value: opt.id,
                label: opt.label,
              }))}
            />
          </div>
        </div>
      )}
      {findings.length === 0 ? (
        <p className="rep-panel-sub rep-section-body">
          Zero findings recorded for this report run.
        </p>
      ) : filtered.length === 0 ? (
        <div className="rep-section-body rep-empty-filter-row">
          <p className="rep-panel-sub">No findings match the active filters.</p>
          <Button
            type="button"
            onClick={() => {
              setSearch("");
              setStateFilter("all");
              setSevFilter("all");
            }}
          >
            Reset finding filters
          </Button>
        </div>
      ) : (
        <ul className="rep-cards-list">
          {filtered.slice(0, limit).map((finding, index) => {
            const state = normalizedFindingState(finding);
            return (
              <li
                key={finding.id ?? `${finding.summary}-${String(index)}`}
                className={`rep-finding-card rep-finding-${finding.severity}`}
              >
                <div className="rep-card-top">
                  <div className="eng-pill-row">
                    <StatusGlyph
                      severity={findingSeverityToOps(finding.severity)}
                    />
                    <Chip>{state}</Chip>
                    {finding.section === undefined ? null : (
                      <Chip>
                        <code className="ui-mono">{finding.section}</code>
                      </Chip>
                    )}
                  </div>
                  <ReceiptChips
                    ids={finding.evidenceReceiptIds}
                    onSelectReceipt={onSelectReceipt}
                  />
                </div>
                <p className="rep-finding-title">{finding.summary}</p>
                {finding.detail === undefined ? null : (
                  <p className="rep-finding-detail">{finding.detail}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {filtered.length > limit ? (
        <Button
          type="button"
          onClick={() => {
            setLimit((current) => current + 50);
          }}
        >
          Show more findings
        </Button>
      ) : null}
    </Section>
  );
}

export function ChecksBreakdown(p: {
  readonly checks: readonly ReportCheckV1[];
  readonly onSelectReceipt: (id: string) => void;
}): React.JSX.Element {
  const { checks, onSelectReceipt } = p;
  const columns = useMemo(
    (): readonly DataTableColumn<ReportCheckV1>[] => [
      {
        key: "label",
        header: "Check",
        sortValue: (check) => check.label,
        render: (check) => (
          <div className="eng-pkg-cell">
            <span className="eng-pkg-name">{check.label}</span>
            <span className="rep-cell-sub mono">{check.id}</span>
          </div>
        ),
      },
      {
        key: "required",
        header: "Requirement",
        sortValue: (check) => (check.required ? 1 : 0),
        render: (check) => (
          <Chip {...toneProps(check.required ? "info" : "neutral")}>
            {check.required ? "Required" : "Optional"}
          </Chip>
        ),
      },
      {
        key: "status",
        header: "Status",
        sortValue: (check) => check.status,
        render: (check) => (
          <Chip
            {...toneProps(
              check.status === "passed"
                ? "ok"
                : check.status === "failed"
                  ? "error"
                  : "warning",
            )}
          >
            {check.status}
          </Chip>
        ),
      },
      {
        key: "summary",
        header: "Summary",
        render: (check) => <p className="eng-summary-clamp">{check.summary}</p>,
      },
      {
        key: "evidence",
        header: "Receipts",
        render: (check) => (
          <ReceiptChips
            ids={check.evidenceReceiptIds}
            onSelectReceipt={onSelectReceipt}
          />
        ),
      },
    ],
    [onSelectReceipt],
  );

  return (
    <Section title="Checks breakdown" count={checks.length}>
      <DataTable
        caption="Report verification checks"
        hideCaption
        rows={checks}
        rowKey={(check) => check.id}
        rowLabel={(check) => check.label}
        columns={columns}
        initialCap={25}
        stack
        emptyMessage="No checks recorded."
      />
    </Section>
  );
}
