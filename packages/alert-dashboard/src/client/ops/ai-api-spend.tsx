import { Temporal } from "@js-temporal/polyfill";
import {
  FigureStrip,
  Meter,
  Section as SectionBlock,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { findMetric } from "@shepherdjerred/ops-model/assemble.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import { OPS_POLICY } from "@shepherdjerred/ops-model/policy.ts";
import type { Section } from "@shepherdjerred/ops-model/snapshot.ts";
import { formatValue, unitFormatter } from "#shared/ops-format";
import { InstantTextSchema } from "#shared/time";

const PROVIDERS = [
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
] as const;

export const API_SPEND_SIGNAL_KINDS = new Set([
  "api-credit",
  "api-provider-spend",
  "api-project-spend",
]);

function money(value: unknown): string {
  return typeof value === "number" ? formatValue(value, "usd") : "Unknown";
}

function DateCell({ value }: { readonly value: unknown }): React.JSX.Element {
  const instant = InstantTextSchema.safeParse(value);
  if (!instant.success) return <>Unknown</>;
  const date = Temporal.Instant.from(instant.data)
    .toZonedDateTimeISO("UTC")
    .toPlainDate();
  return (
    <time dateTime={instant.data}>
      {date.toLocaleString("en-US", { dateStyle: "medium" })}
    </time>
  );
}

function CreditDates({
  expiry,
  renewal,
}: {
  readonly expiry: unknown;
  readonly renewal: unknown;
}): React.JSX.Element {
  if (typeof expiry !== "string" && typeof renewal !== "string")
    return <>Unknown</>;
  return (
    <>
      {typeof expiry === "string" ? (
        <div>
          Expires <DateCell value={expiry} />
        </div>
      ) : null}
      {typeof renewal === "string" ? (
        <div>
          Renews <DateCell value={renewal} />
        </div>
      ) : null}
    </>
  );
}

export function PaidApiSpendPanel({
  section,
}: {
  readonly section: Section;
}): React.JSX.Element {
  const cash = findMetric(section, METRIC_IDS.aiPaidTopUpsUsd);
  const spent = cash?.value ?? null;
  const budget = OPS_POLICY.monthlyPaidApiBudgetUsd;
  const severity = cash?.severity ?? "unknown";
  return (
    <SectionBlock
      title="Paid API charges this month"
      actions={<StatusGlyph severity={severity} />}
    >
      <FigureStrip
        label="Paid API charges"
        figures={[
          {
            label: "Recorded charges",
            value: spent === null ? "Not reconciled" : money(spent),
            hint: `of ${money(budget)} budget`,
          },
        ]}
      />
      <div className="spend-meter">
        <Meter
          block
          label="Paid API charges against budget"
          value={spent}
          max={budget}
          format={unitFormatter("usd")}
          severity={severity === "unknown" ? undefined : severity}
        />
      </div>
      <p className="spend-summary">
        Recorded API credit purchases and billed charges for the UTC month.
      </p>
    </SectionBlock>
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
    <SectionBlock title="Provider API usage and credits">
      <div
        className="ui-table-scroll"
        role="region"
        aria-label="Provider credits and usage"
        tabIndex={0}
      >
        <table className="ui-table" aria-label="Provider credits and usage">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              <th scope="col" className="ui-num">
                Usage this month
              </th>
              <th scope="col" className="ui-num">
                Free credit left
              </th>
              <th scope="col" className="ui-num">
                Allowance per cycle
              </th>
              <th scope="col">Credit dates (UTC)</th>
              <th scope="col">Verified (UTC)</th>
            </tr>
          </thead>
          <tbody>
            {PROVIDERS.map(([provider, label]) => {
              const usage = section.signals.find(
                (signal) => signal.id === `ai:api-provider-spend:${provider}`,
              );
              const credit = section.signals.find(
                (signal) => signal.id === `ai:api-credit:${provider}`,
              );
              const attrs = credit?.attributes;
              const balance =
                attrs?.["stale"] === true
                  ? "Stale"
                  : money(attrs?.["balanceUsd"]);
              return (
                <tr key={provider}>
                  <th scope="row">{label}</th>
                  <td className="ui-num">
                    {money(usage?.attributes["monthToDateUsd"])}
                  </td>
                  <td className="ui-num">
                    {credit?.severity === "warning" ? <>Low · </> : null}
                    {balance}
                  </td>
                  <td className="ui-num">
                    {money(OPS_POLICY.monthlyApiCreditAllowanceUsd[provider])}
                  </td>
                  <td>
                    <CreditDates
                      expiry={attrs?.["expiresAt"]}
                      renewal={attrs?.["renewsAt"]}
                    />
                  </td>
                  <td>
                    <DateCell value={attrs?.["verifiedAt"]} />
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
        <details>
          <summary>Temporal billing accounts ({projects.length})</summary>
          <div
            className="ui-table-scroll"
            role="region"
            aria-label="Temporal billing accounts"
            tabIndex={0}
          >
            <table className="ui-table" aria-label="Temporal billing accounts">
              <thead>
                <tr>
                  <th scope="col">Billing account</th>
                  <th scope="col" className="ui-num">
                    Usage this month
                  </th>
                  <th scope="col" className="ui-num">
                    Monthly cap
                  </th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id}>
                    <th scope="row">{project.title}</th>
                    <td className="ui-num">
                      {money(project.attributes["monthToDateUsd"])}
                    </td>
                    <td className="ui-num">
                      {money(project.attributes["capUsd"])}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </SectionBlock>
  );
}
