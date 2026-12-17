import { Chip, Section as SectionBlock } from "@shepherdjerred/console-ui";
import { findMetric } from "@shepherdjerred/ops-model/assemble.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import type { Section, Signal } from "@shepherdjerred/ops-model/snapshot.ts";
import { formatValue } from "#shared/ops-format";

const PROVIDERS = [
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
] as const;

export const API_SPEND_SIGNAL_KINDS = new Set([
  "api-provider-spend",
  "api-project-spend",
]);

function money(value: unknown): string {
  return typeof value === "number" ? formatValue(value, "usd") : "Unknown";
}

function providerName(value: unknown): string {
  if (value === "openai") return "OpenAI";
  if (value === "anthropic") return "Anthropic";
  return typeof value === "string" ? value : "Unknown";
}

function accountName(project: Signal): string {
  const account = project.attributes["account"];
  return typeof account === "string" && account.length > 0
    ? account
    : project.title;
}

function remainingAllowance(attrs: Signal["attributes"]): number | null {
  if (typeof attrs["remainingUsd"] === "number") {
    return attrs["remainingUsd"];
  }
  if (
    typeof attrs["capUsd"] === "number" &&
    typeof attrs["monthToDateUsd"] === "number"
  ) {
    return Math.max(0, attrs["capUsd"] - attrs["monthToDateUsd"]);
  }
  return null;
}

function CapStatusChip({
  status,
}: {
  readonly status: unknown;
}): React.JSX.Element {
  if (status === "api-managed") {
    return <Chip severity="ok">API-managed</Chip>;
  }
  if (status === "manually-verified") {
    return <Chip severity="info">Console-verified</Chip>;
  }
  return <Chip severity="warning">Unverified</Chip>;
}

function accountLabel(
  project: Signal,
  duplicateNames: ReadonlySet<string>,
): string {
  const name = accountName(project);
  const provider = String(project.attributes["provider"] ?? "");
  const accountId = project.attributes["accountId"];
  if (
    typeof accountId === "string" &&
    accountId !== name &&
    accountId.length > 0 &&
    duplicateNames.has(`${provider}\u{0}${name}`)
  ) {
    return `${name} (${accountId})`;
  }
  return name;
}

function BillingAccountsTable({
  projects,
}: {
  readonly projects: readonly Signal[];
}): React.JSX.Element {
  const warningCount = projects.filter(
    (project) => project.severity === "warning" || project.severity === "error",
  ).length;
  const seenNames = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const project of projects) {
    const key = `${String(project.attributes["provider"] ?? "")}\u{0}${accountName(project)}`;
    if (seenNames.has(key)) duplicateNames.add(key);
    else seenNames.add(key);
  }
  return (
    <details className="spend-accounts">
      <summary className="spend-accounts-summary">
        <span className="spend-accounts-label">
          <span>Provider billing accounts ({projects.length})</span>
          {warningCount > 0 ? (
            <Chip severity="warning">{warningCount} attention</Chip>
          ) : null}
        </span>
      </summary>
      <div
        className="ui-table-scroll"
        role="region"
        aria-label="Provider billing accounts"
        tabIndex={0}
      >
        <table className="ui-table" aria-label="Provider billing accounts">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col">Billing account</th>
              <th scope="col" className="ui-num">
                Usage (MTD)
              </th>
              <th scope="col" className="ui-num">
                Monthly cap
              </th>
              <th scope="col" className="ui-num">
                Remaining allowance
              </th>
              <th scope="col">Cap status</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => {
              const capUsd = project.attributes["capUsd"];
              const remaining = remainingAllowance(project.attributes);
              return (
                <tr key={project.id}>
                  <td>{providerName(project.attributes["provider"])}</td>
                  <th scope="row">{accountLabel(project, duplicateNames)}</th>
                  <td className="ui-num">
                    {money(project.attributes["monthToDateUsd"])}
                  </td>
                  <td className="ui-num">
                    {typeof capUsd === "number" ? money(capUsd) : "Unset"}
                  </td>
                  <td className="ui-num">
                    {remaining === null ? "—" : money(remaining)}
                  </td>
                  <td>
                    <CapStatusChip status={project.attributes["capStatus"]} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function ProviderApiSpendPanel({
  section,
}: {
  readonly section: Section;
}): React.JSX.Element {
  const projects = section.signals.filter(
    (signal) => signal.kind === "api-project-spend",
  );
  const codex =
    findMetric(section, METRIC_IDS.aiCodexApiKeyEstimateUsd)?.value ?? null;
  return (
    <SectionBlock title="Provider API usage">
      <div
        className="ui-table-scroll"
        role="region"
        aria-label="Provider API usage"
        tabIndex={0}
      >
        <table className="ui-table" aria-label="Provider API usage">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" className="ui-num">
                Usage this month
              </th>
            </tr>
          </thead>
          <tbody>
            {PROVIDERS.map(([provider, label]) => {
              const usage = section.signals.find(
                (signal) => signal.id === `ai:api-provider-spend:${provider}`,
              );
              return (
                <tr key={provider}>
                  <th scope="row">{label}</th>
                  <td className="ui-num">
                    {money(usage?.attributes["monthToDateUsd"])}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {codex === null ? null : (
        <p className="spend-summary">
          API-key Codex catalog estimate this month is {money(codex)}.
        </p>
      )}
      {projects.length === 0 ? null : (
        <BillingAccountsTable projects={projects} />
      )}
    </SectionBlock>
  );
}
