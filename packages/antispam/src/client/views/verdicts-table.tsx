import { ShieldCheckIcon, Undo2Icon } from "lucide-react";
import {
  Banner,
  Button,
  Chip,
  DataTable,
  DescriptionList,
  ExactTime,
  State,
  formatPercent,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  actionStatusSeverity,
  aliasClassSeverity,
  canActOnVerdict,
  errorMessage,
  formatActionStatusLabel,
  formatAliasClassLabel,
  formatVerdictLabel,
  verdictSeverity,
  type VerdictItem,
} from "@shepherdjerred/antispam/client/format.ts";

function VerdictDetails({
  row,
}: {
  readonly row: VerdictItem;
}): React.JSX.Element {
  return (
    <div className="antispam-detail-box">
      <DescriptionList
        label="Verdict details"
        items={[
          { label: "Stage", value: row.stage, mono: true },
          { label: "Model", value: row.modelId ?? "None", mono: true },
          { label: "Category", value: row.category },
          {
            label: "Target folder",
            value: row.targetFolder ?? "—",
            mono: true,
          },
          { label: "Auth summary", value: row.authSummary ?? "—", mono: true },
          {
            label: "Obfuscation flags",
            value:
              row.obfuscationFlags.length === 0
                ? "None"
                : row.obfuscationFlags.join(", "),
            mono: true,
          },
          {
            label: "Classified at",
            value: <ExactTime value={row.createdAt} />,
          },
        ]}
      />
      {row.excerptText === null || row.excerptText === "" ? null : (
        <p className="antispam-excerpt">{row.excerptText}</p>
      )}
    </div>
  );
}

function buildVerdictColumns(options: {
  readonly pendingVerdictId: string | null;
  readonly isMutating: boolean;
  readonly onUndo: (id: string) => void;
  readonly onRescue: (id: string) => void;
}): readonly DataTableColumn<VerdictItem>[] {
  return [
    {
      key: "sender",
      header: "Sender & alias",
      wrap: true,
      sortValue: (row) => row.fromAddress,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong ui-mono">{row.fromAddress}</span>
          {row.deliveredTo === null ? null : (
            <span className="ui-muted ui-mono">{row.deliveredTo}</span>
          )}
          <div>
            <Chip severity={aliasClassSeverity(row.aliasClass)}>
              {formatAliasClassLabel(row.aliasClass)}
            </Chip>
          </div>
        </div>
      ),
    },
    {
      key: "subject",
      header: "Subject & reason",
      fill: true,
      wrap: true,
      sortValue: (row) => row.subject,
      render: (row) => (
        <div className="antispam-cell-stack">
          <span className="ui-strong">{row.subject}</span>
          <span className="ui-muted">{row.reason}</span>
          {row.pitchIndicators.length === 0 ? null : (
            <div className="ui-chips">
              {row.pitchIndicators.map((indicator) => (
                <Chip key={indicator}>{indicator}</Chip>
              ))}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "verdict",
      header: "Verdict",
      sortValue: (row) => row.confidence,
      render: (row) => (
        <div className="ui-chips">
          <Chip severity={verdictSeverity(row.verdict)}>
            {formatVerdictLabel(row.verdict)}
          </Chip>
          <Chip label="Conf" value={formatPercent(row.confidence)} />
          <Chip>{row.tierUsed}</Chip>
        </div>
      ),
    },
    {
      key: "actionStatus",
      header: "Status",
      sortValue: (row) => row.actionStatus,
      render: (row) => (
        <Chip severity={actionStatusSeverity(row.actionStatus)}>
          {formatActionStatusLabel(row.actionStatus)}
        </Chip>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (row) => {
        if (!canActOnVerdict(row.actionStatus)) {
          return <span className="ui-muted">—</span>;
        }
        const isBusy =
          options.pendingVerdictId === row.id && options.isMutating;
        return (
          <div className="antispam-inline-row">
            <Button
              disabled={isBusy}
              onClick={() => {
                options.onUndo(row.id);
              }}
            >
              <Undo2Icon aria-hidden="true" />
              Undo
            </Button>
            <Button
              variant="primary"
              disabled={isBusy}
              onClick={() => {
                options.onRescue(row.id);
              }}
            >
              <ShieldCheckIcon aria-hidden="true" />
              Rescue &amp; Allow Sender
            </Button>
          </div>
        );
      },
    },
  ];
}

export type VerdictsTableProps = {
  readonly rows: readonly VerdictItem[];
  readonly hasActiveFilters: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly pendingVerdictId: string | null;
  readonly isMutating: boolean;
  readonly onUndo: (id: string) => void;
  readonly onRescue: (id: string) => void;
};

export function VerdictsTable({
  rows,
  hasActiveFilters,
  isPending,
  isError,
  error,
  pendingVerdictId,
  isMutating,
  onUndo,
  onRescue,
}: VerdictsTableProps): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading verdicts…</State>;
  }
  if (isError && rows.length === 0) {
    return (
      <State kind="error">Failed to load verdicts: {errorMessage(error)}</State>
    );
  }
  const columns = buildVerdictColumns({
    pendingVerdictId,
    isMutating,
    onUndo,
    onRescue,
  });
  return (
    <>
      {isError ? (
        <Banner severity="warning" role="status">
          Failed to refresh verdicts: {errorMessage(error)}. Showing the last
          loaded results.
        </Banner>
      ) : null}
      <DataTable
        caption="Antispam verdicts"
        hideCaption
        rows={rows}
        rowKey={(row) => row.id}
        rowLabel={(row) => `${row.fromAddress} — ${row.subject}`}
        columns={columns}
        renderExpanded={(row) => <VerdictDetails row={row} />}
        emptyMessage={
          hasActiveFilters
            ? "No verdicts match the current filters."
            : "No verdicts recorded yet."
        }
      />
    </>
  );
}
