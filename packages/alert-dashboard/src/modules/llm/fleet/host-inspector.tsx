/** One host: what toolkit reports, and every subscription caller seen on it. */
import { RouterLink } from "@shepherdjerred/console-client";
import {
  CopyButton,
  DataTable,
  DescriptionList,
  RelativeTime,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { formatInstant } from "#client/time.ts";
import {
  formatInt,
  harnessTitle,
  providerTitle,
} from "#modules/llm/presentation.ts";
import { fleetQuery } from "#modules/llm/reports/api.ts";
import type { FleetHost } from "#modules/llm/reports/schema.ts";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { lensHref } from "#modules/llm/workbench/search.ts";

import { withExpectedHosts } from "./parity.ts";
import { QuotaCards } from "./quota-cards.tsx";

const COLUMNS: readonly DataTableColumn<FleetHost["harnesses"][number]>[] = [
  {
    key: "caller",
    header: "Harness",
    isRowHeader: true,
    sortValue: (row) => row.caller,
    render: (row) => (
      <span className="llm-two-lines">
        {harnessTitle(row.caller)}
        <small>{providerTitle(row.provider)}</small>
      </span>
    ),
  },
  {
    key: "requests",
    header: "Requests, 30d",
    align: "right",
    sortValue: (row) => row.request_count,
    render: (row) => formatInt(row.request_count),
  },
  {
    key: "seen",
    header: "Last used",
    sortValue: (row) => row.last_seen_at,
    render: (row) => <RelativeTime value={row.last_seen_at} />,
  },
];

function reportFacts(beat: NonNullable<FleetHost["heartbeat"]>) {
  return [
    {
      label: "Last report",
      value: (
        <>
          {`${formatInstant(beat.last_seen_at)}, `}
          <RelativeTime value={beat.last_seen_at} />
        </>
      ),
    },
    { label: "Toolkit", value: beat.toolkit_version, mono: true },
    { label: "Gateway proxy", value: beat.proxy_enabled ? "On" : "Off" },
    {
      label: "Gateway certificate",
      value:
        beat.ca_not_after === null
          ? "None reported"
          : `Until ${formatInstant(beat.ca_not_after)}`,
    },
    {
      label: "Installed harnesses",
      value:
        beat.installed_clis.length === 0
          ? "None"
          : beat.installed_clis.map((cli) => harnessTitle(cli)).join(", "),
      wide: true,
    },
  ];
}

function HostDetail({ host }: { readonly host: FleetHost }): React.JSX.Element {
  return (
    <div className="llm-detail-stack">
      {host.heartbeat === null ? (
        <State kind="empty">
          toolkit has never reported from this host, so its proxy, certificate
          and version are unknown.
        </State>
      ) : (
        <DescriptionList label="Report" items={reportFacts(host.heartbeat)} />
      )}
      <section className="llm-ledger" aria-label="Subscription use">
        <header>
          <h3>Subscription use, 30 days</h3>
          <RouterLink
            href={lensHref("/llm/traces", {
              view: "flat",
              range: "30d",
              host: [host.host],
            })}
          >
            See requests
          </RouterLink>
        </header>
        {host.harnesses.length === 0 ? (
          <State kind="empty">Nothing came through the gateway.</State>
        ) : (
          <DataTable
            caption="Subscription use"
            hideCaption
            stack
            rows={host.harnesses}
            rowKey={(row) => `${row.caller}/${row.provider}`}
            columns={COLUMNS}
            defaultSort={{ key: "requests", direction: "descending" }}
          />
        )}
      </section>
      <section className="llm-ledger" aria-label="Quota windows">
        <header>
          <h3>Quota windows read here</h3>
        </header>
        <QuotaCards hosts={[host.host]} heading="h4" />
      </section>
    </div>
  );
}

export function HostInspector({
  name,
  onClose,
}: {
  readonly name: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const fleet = useQuery(fleetQuery());
  return (
    <ContextInspector
      kind="Host"
      title={name}
      actions={
        <CopyButton
          text="toolkit llm proxy status --json"
          label="Copy proxy CLI"
          variant="text"
        />
      }
      onClose={onClose}
    >
      <ReportBlock query={fleet} label="Host">
        {(hosts) => {
          const host = withExpectedHosts(hosts).find(
            (entry) => entry.host === name,
          );
          return host === undefined ? (
            <State kind="empty">No host with this name was seen.</State>
          ) : (
            <HostDetail host={host} />
          );
        }}
      </ReportBlock>
    </ContextInspector>
  );
}
