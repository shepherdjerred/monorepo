/** Which hosts and harnesses go through the gateway, and which went quiet. */
import { Temporal } from "@js-temporal/polyfill";
import { CopyButton, StatusMatrix, useNow } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import { LlmConsoleShell } from "#modules/llm/layout.tsx";
import { formatInt } from "#modules/llm/presentation.ts";
import { fleetQuery } from "#modules/llm/reports/api.ts";
import type { FleetHost } from "#modules/llm/reports/schema.ts";
import { Kpi } from "#modules/llm/workbench/kpi.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  hostSelection,
  parseSelection,
  useWorkbench,
  type FilterKey,
} from "#modules/llm/workbench/search.ts";

import { HostInspector } from "./host-inspector.tsx";
import {
  caCell,
  commonVersion,
  fleetCounts,
  harnessCell,
  HARNESSES,
  otherCallers,
  proxyCell,
  reportCell,
  versionCell,
  withExpectedHosts,
} from "./parity.ts";
import { QuotaCards } from "./quota-cards.tsx";

import "./fleet.css";

const SUPPORTED: ReadonlySet<FilterKey> = new Set(["host"]);
const HEALTH_COLUMNS = [
  { key: "report", label: "Last report" },
  { key: "proxy", label: "Proxy" },
  { key: "ca", label: "Certificate" },
  { key: "version", label: "Toolkit" },
];

function FleetStrip({
  hosts,
  now,
}: {
  readonly hosts: readonly FleetHost[];
  readonly now: Temporal.Instant;
}): React.JSX.Element {
  const counts = fleetCounts(hosts, now);
  const unknown =
    counts.unknown === 0 ? "" : `, ${formatInt(counts.unknown)} unknown`;
  return (
    <div className="llm-slice">
      <dl className="llm-kpis" aria-label="Fleet health">
        <Kpi
          label="Hosts reporting"
          value={`${formatInt(counts.reporting)} / ${formatInt(counts.hosts)}`}
          hint="in the last 24 hours"
        />
        <Kpi
          label="Proxy on"
          value={`${formatInt(counts.proxied)} / ${formatInt(counts.hosts)}`}
          hint={`of all hosts${unknown}`}
        />
        <Kpi
          label="Certificates to renew"
          value={formatInt(counts.expiring)}
          hint={`expired or within 30 days${unknown}`}
        />
        <Kpi
          label="Toolkit out of step"
          value={formatInt(counts.outOfStep)}
          hint={`not the version most hosts run${unknown}`}
        />
      </dl>
    </div>
  );
}

function HostName({
  host,
  onOpen,
}: {
  readonly host: string;
  readonly onOpen: (host: string) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="llm-row-btn llm-host"
      onClick={() => {
        onOpen(host);
      }}
    >
      {host}
    </button>
  );
}

type MatrixProps = {
  readonly hosts: readonly FleetHost[];
  readonly onOpen: (host: string) => void;
};

function HealthMatrix({
  hosts,
  common,
  now,
  onOpen,
}: MatrixProps & {
  /** The version of the whole fleet, also when one host is shown. */
  readonly common: string | null;
  readonly now: Temporal.Instant;
}): React.JSX.Element {
  return (
    <StatusMatrix
      caption="Host setup"
      hideCaption
      rowHeaderLabel="Host"
      columns={HEALTH_COLUMNS}
      rows={hosts.map((host) => ({
        key: host.host,
        label: <HostName host={host.host} onOpen={onOpen} />,
        cells: {
          report: reportCell(host, now),
          proxy: proxyCell(host, now),
          ca: caCell(host, now),
          version: versionCell(host, common, now),
        },
      }))}
      emptyMessage="No workstation matches this filter."
    />
  );
}

function HarnessMatrix({ hosts, onOpen }: MatrixProps): React.JSX.Element {
  return (
    <StatusMatrix
      caption="Harnesses by host"
      hideCaption
      rowHeaderLabel="Host"
      columns={HARNESSES}
      rows={hosts.map((host) => {
        const others = otherCallers(host);
        return {
          key: host.host,
          label: <HostName host={host.host} onOpen={onOpen} />,
          ...(others.length === 0 ? {} : { meta: `also ${others.join(", ")}` }),
          cells: Object.fromEntries(
            HARNESSES.map(({ key }) => [key, harnessCell(host, key)]),
          ),
        };
      })}
      emptyMessage="No workstation matches this filter."
    />
  );
}

export function LlmFleetPage(): React.JSX.Element {
  const { search, update } = useWorkbench();
  const fleet = useQuery(fleetQuery());
  const now = Temporal.Instant.fromEpochMilliseconds(useNow());
  const selection = parseSelection(search);
  const selected = selection?.kind === "host" ? selection.name : null;
  const open = (host: string): void => {
    update({ selected: hostSelection(host) });
  };
  return (
    <LlmConsoleShell
      title="Fleet"
      lens="/llm/fleet"
      supported={SUPPORTED}
      inspector={
        selected === null ? null : (
          <HostInspector
            key={selected}
            name={selected}
            onClose={() => {
              update({ selected: undefined });
            }}
          />
        )
      }
    >
      <ReportBlock query={fleet} label="Fleet">
        {(reported) => {
          const hosts = withExpectedHosts(reported);
          const shown = hosts.filter(
            ({ host }) => search.host?.includes(host) ?? true,
          );
          return (
            <>
              <FleetStrip hosts={hosts} now={now} />
              <Panel
                title="Host setup"
                note="as toolkit last reported it"
                actions={
                  <CopyButton
                    text="toolkit llm proxy status --json"
                    label="Copy proxy status CLI"
                    variant="text"
                  />
                }
              >
                <HealthMatrix
                  hosts={shown}
                  common={commonVersion(hosts, now)}
                  now={now}
                  onOpen={open}
                />
              </Panel>
              <Panel
                title="Harnesses"
                note="last subscription request through the gateway in 30 days"
              >
                <HarnessMatrix hosts={shown} onOpen={open} />
              </Panel>
            </>
          );
        }}
      </ReportBlock>
      <Panel title="Quota windows" note="as each harness last read them">
        <QuotaCards hosts={search.host} heading="h3" />
      </Panel>
    </LlmConsoleShell>
  );
}
