/**
 * Shared Findings table, KPI strip, Focus mode logic, and filter bar used by
 * both `/security/$project/findings` and `/security/findings`.
 */
import {
  Banner,
  Button,
  Chip,
  DataTable,
  FilterBar,
  RelativeTime,
  type DataTableColumn,
  type Figure,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { FocusIcon } from "lucide-react";
import { useMemo } from "react";
import {
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  isOpenFindingStatus,
  type FindingSummary,
  type ProjectSummary,
} from "#shared/contract.ts";
import {
  FINDING_STATUS_LABEL,
  isFocusFinding,
  SEVERITY_LABEL,
  SEVERITY_RANK,
  sortFindings,
} from "#client/format.ts";
import { FindingRowContextMenu } from "#client/finding-context-menu.tsx";
import { findingDetailPath } from "#client/paths.ts";
import {
  FindingSeverityGlyph,
  FindingStatusChip,
  ReproStatusChip,
} from "#client/ui.tsx";

export type FindingsFilterState = {
  readonly q: string;
  readonly severity: string;
  readonly status: string;
  readonly category: string;
  readonly submodule: string;
  readonly project: string;
  readonly focusParam: "0" | "1" | undefined;
};

export function isFocusModeEnabled(filter: FindingsFilterState): boolean {
  if (filter.focusParam === "0") return false;
  if (filter.focusParam === "1") return true;
  // Explicit status or severity filter widens beyond focus mode automatically.
  if (filter.status !== "" || filter.severity !== "") return false;
  return true;
}

export function filterFindings(
  findings: readonly FindingSummary[],
  filter: FindingsFilterState,
): {
  readonly visible: readonly FindingSummary[];
  readonly hiddenByFocus: number;
  readonly focusActive: boolean;
} {
  const focusActive = isFocusModeEnabled(filter);
  const needle = filter.q.trim().toLowerCase();

  const matchingBase = sortFindings(findings).filter((finding) => {
    const mismatch =
      (filter.project !== "" && finding.projectSlug !== filter.project) ||
      (filter.submodule !== "" && finding.submoduleSlug !== filter.submodule) ||
      (filter.category !== "" && finding.category !== filter.category) ||
      (filter.severity !== "" && finding.severity !== filter.severity) ||
      (filter.status !== "" && finding.status !== filter.status);
    if (mismatch) return false;
    if (needle !== "") {
      const hay = [
        finding.identifier,
        finding.title,
        finding.category,
        finding.cwe ?? "",
        finding.impact,
        finding.submoduleName ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  if (!focusActive) {
    return { visible: matchingBase, hiddenByFocus: 0, focusActive };
  }

  const visible = matchingBase.filter((finding) => isFocusFinding(finding));
  return {
    visible,
    hiddenByFocus: matchingBase.length - visible.length,
    focusActive,
  };
}

export function findingsFigures(findings: readonly FindingSummary[]): Figure[] {
  let open = 0;
  let critHigh = 0;
  let medium = 0;
  let lowInfo = 0;
  let closed = 0;
  for (const finding of findings) {
    if (isOpenFindingStatus(finding.status)) {
      open += 1;
      if (finding.severity === "critical" || finding.severity === "high") {
        critHigh += 1;
      } else if (finding.severity === "medium") {
        medium += 1;
      } else {
        lowInfo += 1;
      }
    } else {
      closed += 1;
    }
  }
  return [
    {
      label: "Open",
      value: open,
      ...(open > 0 ? { severity: "warning" as const } : {}),
    },
    {
      label: "Critical / High",
      value: critHigh,
      ...(critHigh > 0 ? { severity: "error" as const } : {}),
    },
    {
      label: "Medium",
      value: medium,
      ...(medium > 0 ? { severity: "warning" as const } : {}),
    },
    { label: "Low / Info", value: lowInfo },
    { label: "Closed", value: closed },
  ];
}

function FindingsFilterControls({
  filter,
  focusActive,
  showProject,
  projects,
  submodules,
  categories,
  onPatchFilter,
}: {
  readonly filter: FindingsFilterState;
  readonly focusActive: boolean;
  readonly showProject: boolean;
  readonly projects: readonly ProjectSummary[];
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly categories: readonly string[];
  readonly onPatchFilter: (
    patch: Readonly<Record<string, string | undefined>>,
  ) => void;
}): React.JSX.Element {
  return (
    <>
      <Button
        type="button"
        aria-pressed={focusActive}
        onClick={() => {
          onPatchFilter({
            focus: focusActive ? "0" : "1",
            ...(focusActive ? {} : { status: undefined, severity: undefined }),
          });
        }}
      >
        <FocusIcon aria-hidden="true" />
        Focus mode
      </Button>
      {showProject && projects.length > 0 ? (
        <select
          aria-label="Project filter"
          className="ui-field-control"
          value={filter.project}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onPatchFilter({ project: value === "" ? undefined : value });
          }}
        >
          <option value="">All projects</option>
          {projects.map((project) => (
            <option key={project.slug} value={project.slug}>
              {project.name}
            </option>
          ))}
        </select>
      ) : null}
      <select
        aria-label="Severity filter"
        className="ui-field-control"
        value={filter.severity}
        onChange={(event) => {
          const value = event.currentTarget.value;
          onPatchFilter({
            severity: value === "" ? undefined : value,
            focus: value === "" ? undefined : "0",
          });
        }}
      >
        <option value="">All severities</option>
        {FINDING_SEVERITIES.map((sev) => (
          <option key={sev} value={sev}>
            {SEVERITY_LABEL[sev]}
          </option>
        ))}
      </select>
      <select
        aria-label="Status filter"
        className="ui-field-control"
        value={filter.status}
        onChange={(event) => {
          const value = event.currentTarget.value;
          onPatchFilter({
            status: value === "" ? undefined : value,
            focus: value === "" ? undefined : "0",
          });
        }}
      >
        <option value="">All statuses</option>
        {FINDING_STATUSES.map((status) => (
          <option key={status} value={status}>
            {FINDING_STATUS_LABEL[status]}
          </option>
        ))}
      </select>
      {categories.length > 0 ? (
        <select
          aria-label="Category filter"
          className="ui-field-control"
          value={filter.category}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onPatchFilter({ category: value === "" ? undefined : value });
          }}
        >
          <option value="">All categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      ) : null}
      {!showProject && submodules.length > 0 ? (
        <select
          aria-label="Submodule filter"
          className="ui-field-control"
          value={filter.submodule}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onPatchFilter({ submodule: value === "" ? undefined : value });
          }}
        >
          <option value="">All submodules</option>
          {submodules.map((sub) => (
            <option key={sub.slug} value={sub.slug}>
              {sub.name}
            </option>
          ))}
        </select>
      ) : null}
    </>
  );
}

export function FindingsTableView({
  findings,
  filter,
  onPatchFilter,
  showProject = false,
  projects = [],
  submodules = [],
  caption = "Security findings",
}: {
  readonly findings: readonly FindingSummary[];
  readonly filter: FindingsFilterState;
  readonly onPatchFilter: (
    patch: Readonly<Record<string, string | undefined>>,
  ) => void;
  readonly showProject?: boolean;
  readonly projects?: readonly ProjectSummary[];
  readonly submodules?: readonly {
    readonly slug: string;
    readonly name: string;
  }[];
  readonly caption?: string;
}): React.JSX.Element {
  const categories = useMemo(
    () =>
      [...new Set(findings.map((item) => item.category))].toSorted((a, b) =>
        a.localeCompare(b),
      ),
    [findings],
  );

  const { visible, hiddenByFocus, focusActive } = useMemo(
    () => filterFindings(findings, filter),
    [findings, filter],
  );

  const hasFilters =
    filter.q !== "" ||
    filter.severity !== "" ||
    filter.status !== "" ||
    filter.category !== "" ||
    filter.submodule !== "" ||
    filter.project !== "" ||
    filter.focusParam === "0";

  const columns: readonly DataTableColumn<FindingSummary>[] = useMemo(
    () => [
      {
        key: "finding",
        header: "Finding",
        isRowHeader: true,
        fill: true,
        wrap: true,
        sortValue: (row) => row.number,
        exportValue: (row) => `${row.identifier} ${row.title}`,
        render: (row) => (
          <div className="sec-finding-cell">
            <RouterLink
              className="ui-row-link"
              href={findingDetailPath(row.projectSlug, row.identifier)}
            >
              <span className="ui-mono ui-muted">{row.identifier}</span>{" "}
              <span>{row.title}</span>
            </RouterLink>
            <div className="sec-finding-meta">
              {showProject ? <Chip>{row.projectSlug}</Chip> : null}
              {row.submoduleName === null ? null : (
                <Chip>{row.submoduleName}</Chip>
              )}
              <Chip>{row.category}</Chip>
              {row.cwe === null ? null : <Chip>{row.cwe}</Chip>}
              <FindingStatusChip status={row.status} />
              <RelativeTime value={row.createdAt} />
            </div>
          </div>
        ),
      },
      {
        key: "impact",
        header: "Impact",
        wrap: true,
        sortValue: (row) => row.impact,
        render: (row) => (
          <span className="sec-impact-cell ui-muted">
            {row.impact.trim() === "" ? "—" : row.impact}
          </span>
        ),
      },
      {
        key: "severity",
        header: "Severity",
        sortValue: (row) => SEVERITY_RANK[row.severity],
        exportValue: (row) => row.severity,
        render: (row) => <FindingSeverityGlyph severity={row.severity} />,
      },
      {
        key: "reproduction",
        header: "Reproduction",
        sortValue: (row) => row.reproductionStatus,
        render: (row) => <ReproStatusChip status={row.reproductionStatus} />,
      },
    ],
    [showProject],
  );

  return (
    <>
      <FilterBar
        search={{
          label: "Search findings",
          placeholder: "Search SEC-N, title, CWE, impact…",
          value: filter.q,
          onChange: (value) => {
            onPatchFilter({ q: value === "" ? undefined : value });
          },
        }}
        filters={
          <FindingsFilterControls
            filter={filter}
            focusActive={focusActive}
            showProject={showProject}
            projects={projects}
            submodules={submodules}
            categories={categories}
            onPatchFilter={onPatchFilter}
          />
        }
        count={{
          shown: visible.length,
          total: findings.length,
          noun: { one: "finding", other: "findings" },
        }}
        active={hasFilters}
        onClear={() => {
          onPatchFilter({
            q: undefined,
            severity: undefined,
            status: undefined,
            category: undefined,
            submodule: undefined,
            project: undefined,
            focus: undefined,
          });
        }}
      />
      {focusActive && hiddenByFocus > 0 ? (
        <Banner
          severity="info"
          actions={
            <Button
              type="button"
              onClick={() => {
                onPatchFilter({ focus: "0" });
              }}
            >
              Show all
            </Button>
          }
        >
          Focus mode hides {String(hiddenByFocus)} lower-severity, postponed or
          closed {hiddenByFocus === 1 ? "finding" : "findings"}.
        </Banner>
      ) : null}
      <FindingRowContextMenu rows={visible}>
        <DataTable
          caption={caption}
          hideCaption
          rows={visible}
          rowKey={(row) => row.id}
          rowLabel={(row) => `${row.identifier} ${row.title}`}
          columns={columns}
          keyboardNavigation
          exportFilename="security-findings"
          stack
          emptyMessage={
            focusActive && hiddenByFocus > 0
              ? "No open medium, high, or critical findings match."
              : "No findings match the current filters."
          }
        />
      </FindingRowContextMenu>
    </>
  );
}
