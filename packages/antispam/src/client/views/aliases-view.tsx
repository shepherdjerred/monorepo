import { useQuery } from "@tanstack/react-query";
import {
  Banner,
  Chip,
  DataTable,
  DescriptionList,
  HeaderBar,
  RelativeTime,
  Section,
  State,
  formatCount,
  formatPercent,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  errorMessage,
  modeSeverity,
  spamRatioSeverity,
  type AliasStatsItem,
} from "@shepherdjerred/antispam/client/format.ts";
import { useTRPC } from "@shepherdjerred/antispam/client/trpc.ts";

function spamRatio(row: AliasStatsItem): number {
  return row.totalCount > 0 ? row.spamCount / row.totalCount : 0;
}

const ALIAS_COLUMNS: readonly DataTableColumn<AliasStatsItem>[] = [
  {
    key: "deliveredTo",
    header: "Delivered-To alias",
    fill: true,
    sortValue: (row) => row.deliveredTo,
    render: (row) => <span className="ui-mono">{row.deliveredTo}</span>,
  },
  {
    key: "accountId",
    header: "Account",
    sortValue: (row) => row.accountId,
    render: (row) => <span className="ui-mono">{row.accountId}</span>,
  },
  {
    key: "totalCount",
    header: "Total",
    align: "right",
    sortValue: (row) => row.totalCount,
    render: (row) => formatCount(row.totalCount),
  },
  {
    key: "spamCount",
    header: "Spam",
    align: "right",
    sortValue: (row) => row.spamCount,
    render: (row) => formatCount(row.spamCount),
  },
  {
    key: "rescuedCount",
    header: "Rescued",
    align: "right",
    sortValue: (row) => row.rescuedCount,
    render: (row) => formatCount(row.rescuedCount),
  },
  {
    key: "spamRatio",
    header: "Spam ratio",
    align: "right",
    sortValue: (row) => spamRatio(row),
    render: (row) => {
      const ratio = spamRatio(row);
      return (
        <Chip severity={spamRatioSeverity(ratio)}>{formatPercent(ratio)}</Chip>
      );
    },
  },
  {
    key: "lastSeenAt",
    header: "Last seen",
    sortValue: (row) => row.lastSeenAt,
    render: (row) => <RelativeTime value={row.lastSeenAt} />,
  },
];

export function AliasesView(): React.JSX.Element {
  const trpc = useTRPC();
  const overviewQuery = useQuery(trpc.overview.queryOptions());
  const aliasesQuery = useQuery(trpc.aliases.list.queryOptions());

  const aliases = aliasesQuery.data ?? [];

  return (
    <main id="main">
      <title>Aliases &amp; Health · Antispam</title>
      <HeaderBar title="Aliases & Health" />

      <Section title="Stream & Flags health">
        {overviewQuery.isError && overviewQuery.data !== undefined ? (
          <Banner severity="warning" role="status">
            Failed to refresh stream &amp; flags health:{" "}
            {errorMessage(overviewQuery.error)}. Showing the last loaded state.
          </Banner>
        ) : null}

        {overviewQuery.isPending ? (
          <State kind="loading">Loading stream and flags health…</State>
        ) : overviewQuery.isError && overviewQuery.data === undefined ? (
          <State kind="error">
            Failed to load stream and flags health:{" "}
            {errorMessage(overviewQuery.error)}
          </State>
        ) : (
          <div className="ui-section-body">
            <DescriptionList
              label="Stream and feature flags health"
              items={[
                {
                  label: "Cursor event seq",
                  value: overviewQuery.data.cursorEventSeq,
                  mono: true,
                },
                {
                  label: "antispam-mode",
                  value: (
                    <Chip
                      severity={modeSeverity(overviewQuery.data.flags.mode)}
                    >
                      {overviewQuery.data.flags.mode}
                    </Chip>
                  ),
                },
                {
                  label: "antispam-tier1-model",
                  value: overviewQuery.data.flags.tier1Model,
                  mono: true,
                },
                {
                  label: "antispam-tier2-model",
                  value: overviewQuery.data.flags.tier2Model,
                  mono: true,
                },
                {
                  label: "antispam-confidence-threshold",
                  value: formatPercent(
                    overviewQuery.data.flags.confidenceThreshold,
                  ),
                  mono: true,
                },
              ]}
            />
          </div>
        )}
      </Section>

      <Section title="Noisy aliases" count={aliases.length}>
        {aliasesQuery.isError && aliasesQuery.data !== undefined ? (
          <Banner severity="warning" role="status">
            Failed to refresh aliases: {errorMessage(aliasesQuery.error)}.
            Showing the last loaded stats.
          </Banner>
        ) : null}

        {aliasesQuery.isPending ? (
          <State kind="loading">Loading alias statistics…</State>
        ) : aliasesQuery.isError && aliasesQuery.data === undefined ? (
          <State kind="error">
            Failed to load alias statistics: {errorMessage(aliasesQuery.error)}
          </State>
        ) : (
          <DataTable
            caption="Noisy email aliases"
            hideCaption
            rows={aliases}
            rowKey={(row) => row.id}
            rowLabel={(row) => row.deliveredTo}
            columns={ALIAS_COLUMNS}
            emptyMessage="No alias statistics recorded yet."
          />
        )}
      </Section>
    </main>
  );
}
