/**
 * Incidents list DataTable with sortable columns, CSV/JSON export, j/k row
 * navigation, and a row ContextMenu (Open, Copy INC-N, Copy CLI command) with
 * Toast feedback.
 */
import {
  Chip,
  ContextMenu,
  DataTable,
  MenuItem,
  MenuSeparator,
  State,
  isContextMenuKey,
  toast,
  type DataTableColumn,
  type DataTableExportColumn,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { CopyIcon, ExternalLinkIcon, TerminalIcon } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  isOpenStatus,
  type IncidentSeverity,
  type IncidentSummary,
} from "#shared/contract.ts";
import {
  describeCommand,
  formatAge,
  KIND_LABEL,
  SEVERITY_LABEL,
  STATUS_LABEL,
  systemLabel,
} from "#client/format.ts";
import { incidentPath } from "#client/paths.ts";
import {
  CommandState,
  SeverityGlyph,
  StatusBadge,
  SystemList,
} from "#client/ui.tsx";

const CURRENT_ROW_SELECTOR = "tr[data-current][data-key]";

const SEVERITY_ORDER: Readonly<Record<IncidentSeverity, number>> = {
  sev1: 0,
  sev2: 1,
  sev3: 2,
};

export function incidentCliCommand(identifier: string): string {
  return `toolkit incident show ${identifier}`;
}

async function copyAndToast(value: string, description: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toast.notify(`Copied ${description}`);
  } catch {
    toast.error(`Clipboard copy failed for ${description}`);
  }
}

type KeyedElement =
  | Element
  | { readonly dataset: Readonly<Record<string, string | undefined>> };

function keyFromElement(el: KeyedElement | null): string | null {
  return el !== null && "dataset" in el ? (el.dataset["key"] ?? null) : null;
}

/**
 * Resolves the row key for a context menu open event, falling back to the
 * DataTable's keyboard-navigated current row (`tr[data-current][data-key]`).
 */
export function resolveContextMenuRowKey(
  target: KeyedElement | null,
  container: {
    readonly querySelector: (selector: string) => KeyedElement | null;
  } | null,
): string | null {
  return (
    keyFromElement(target) ??
    keyFromElement(container?.querySelector(CURRENT_ROW_SELECTOR) ?? null)
  );
}

function retargetKeyboardContextMenu(
  event: KeyboardEvent<HTMLElement>,
  container: Element | null,
): void {
  if (!isContextMenuKey(event)) return;
  const row = container?.querySelector(CURRENT_ROW_SELECTOR) ?? null;
  if (!(row instanceof HTMLElement)) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + Math.min(16, rect.width / 2),
      clientY: rect.top + Math.min(rect.height, 28),
    }),
  );
}

function IncidentRowContextMenu({
  rows,
  onOpen,
  children,
}: {
  readonly rows: readonly IncidentSummary[];
  readonly onOpen: (incident: IncidentSummary) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRow =
    activeKey === null
      ? undefined
      : rows.find((row) => row.identifier === activeKey);

  return (
    <div
      ref={containerRef}
      onKeyDownCapture={(event) => {
        retargetKeyboardContextMenu(event, containerRef.current);
      }}
    >
      <ContextMenu
        label={
          activeRow === undefined
            ? "Incident actions"
            : `Actions for ${activeRow.identifier}`
        }
        targets="tr[data-key]"
        onOpenChange={(open, { target }) => {
          setActiveKey(
            open
              ? resolveContextMenuRowKey(target, containerRef.current)
              : null,
          );
        }}
        menu={
          activeRow === undefined ? null : (
            <>
              <MenuItem
                icon={ExternalLinkIcon}
                onSelect={() => {
                  onOpen(activeRow);
                }}
              >
                Open {activeRow.identifier}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  void copyAndToast(activeRow.identifier, activeRow.identifier);
                }}
              >
                Copy {activeRow.identifier}
              </MenuItem>
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  const cmd = incidentCliCommand(activeRow.identifier);
                  void copyAndToast(cmd, cmd);
                }}
              >
                Copy CLI command
              </MenuItem>
            </>
          )
        }
      >
        {children}
      </ContextMenu>
    </div>
  );
}

function incidentColumns(
  nowMs: number,
): readonly DataTableColumn<IncidentSummary>[] {
  return [
    {
      key: "incident",
      header: "Incident",
      wrap: true,
      sortValue: (incident) => incident.number,
      render: (incident) => (
        <>
          <RouterLink
            className="ui-row-link"
            href={incidentPath(incident.number)}
          >
            <span className="ui-mono ui-muted">{incident.identifier}</span>{" "}
            <span
              className={isOpenStatus(incident.status) ? undefined : "ui-muted"}
            >
              {incident.title}
            </span>
          </RouterLink>
          {incident.kind === "maintenance" ? (
            <>
              {" "}
              <Chip>{KIND_LABEL.maintenance}</Chip>
            </>
          ) : null}
        </>
      ),
    },
    {
      key: "severity",
      header: "Severity",
      sortValue: (incident) => SEVERITY_ORDER[incident.severity],
      render: (incident) => <SeverityGlyph severity={incident.severity} />,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (incident) => STATUS_LABEL[incident.status],
      render: (incident) => <StatusBadge status={incident.status} />,
    },
    {
      key: "systems",
      header: "Systems",
      sortValue: (incident) => incident.systems.map(systemLabel).join(", "),
      render: (incident) => <SystemList systems={incident.systems} />,
    },
    {
      key: "command",
      header: "Command",
      wrap: true,
      sortValue: (incident) =>
        describeCommand(incident.command, nowMs, incident.kind).label,
      render: (incident) => (
        <CommandState
          command={incident.command}
          kind={incident.kind}
          nowMs={nowMs}
        />
      ),
    },
    {
      key: "firing",
      header: "Firing signals",
      align: "right",
      sortValue: (incident) => incident.firingSignals,
      render: (incident) => incident.firingSignals,
    },
    {
      key: "affected",
      header: "Affected",
      align: "right",
      sortValue: (incident) => incident.affectedCount,
      render: (incident) => incident.affectedCount,
    },
    {
      key: "age",
      header: "Age",
      align: "right",
      sortValue: (incident) => Date.parse(incident.declaredAt),
      render: (incident) => (
        <time dateTime={incident.declaredAt}>
          {formatAge(incident.declaredAt, nowMs)}
        </time>
      ),
    },
  ];
}

function incidentExportColumns(
  nowMs: number,
): readonly DataTableExportColumn<IncidentSummary>[] {
  return [
    { key: "identifier", header: "Incident", value: (row) => row.identifier },
    { key: "title", header: "Title", value: (row) => row.title },
    { key: "kind", header: "Kind", value: (row) => KIND_LABEL[row.kind] },
    {
      key: "severity",
      header: "Severity",
      value: (row) => SEVERITY_LABEL[row.severity],
    },
    {
      key: "status",
      header: "Status",
      value: (row) => STATUS_LABEL[row.status],
    },
    {
      key: "systems",
      header: "Systems",
      value: (row) => row.systems.map(systemLabel).join(", "),
    },
    {
      key: "command",
      header: "Command",
      value: (row) => describeCommand(row.command, nowMs, row.kind).label,
    },
    {
      key: "firing",
      header: "Firing signals",
      value: (row) => row.firingSignals,
    },
    { key: "affected", header: "Affected", value: (row) => row.affectedCount },
    {
      key: "declaredAt",
      header: "Declared at",
      value: (row) => row.declaredAt,
    },
  ];
}

export function IncidentTable({
  incidents,
  nowMs,
  caption,
  exportFilename = "incidents",
  onRowOpen,
}: {
  readonly incidents: readonly IncidentSummary[];
  readonly nowMs: number;
  /** The table's accessible name. */
  readonly caption: string;
  readonly exportFilename?: string | undefined;
  readonly onRowOpen?: ((incident: IncidentSummary) => void) | undefined;
}): React.JSX.Element {
  const columns = useMemo(() => incidentColumns(nowMs), [nowMs]);
  const exportColumns = useMemo(() => incidentExportColumns(nowMs), [nowMs]);

  if (incidents.length === 0)
    return <State kind="empty">No incidents match these filters.</State>;

  const openIncident = (incident: IncidentSummary): void => {
    if (onRowOpen !== undefined) {
      onRowOpen(incident);
      return;
    }
    if ("location" in globalThis) {
      globalThis.location.assign(incidentPath(incident.number));
    }
  };

  return (
    <IncidentRowContextMenu rows={incidents} onOpen={openIncident}>
      <DataTable
        caption={caption}
        hideCaption
        rows={incidents}
        rowKey={(incident) => incident.identifier}
        rowLabel={(incident) => `${incident.identifier} ${incident.title}`}
        columns={columns}
        exportFilename={exportFilename}
        exportColumns={exportColumns}
        emptyMessage="No incidents match these filters."
        keyboardNavigation
        onRowOpen={openIncident}
        stack
      />
    </IncidentRowContextMenu>
  );
}
