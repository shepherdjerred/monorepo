import { RouterLink } from "@shepherdjerred/console-client";
import { Section, State, StatusGlyph, Tabs } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { worstSeverity } from "@shepherdjerred/ops-model/severity.ts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { DeliveryReadinessPanel } from "./service-views/delivery-readiness-panel.tsx";
import { OpsApiError, serviceQuery } from "./ops-api.ts";
import {
  ChangeTimeline,
  ExternalLinkButton,
  PageHeading,
  RangePicker,
} from "./ops-ui.tsx";
import { InvestigatePanel } from "./investigate/investigate-panel.tsx";
import { renderEngineeringServiceView } from "./service-views/engineering-views.tsx";
import {
  renderPlatformServiceView,
  UniversalServiceTelemetry,
} from "./service-views/platform-views.tsx";
import {
  renderProductServiceView,
  ServiceConsoleLink,
} from "./service-views/product-views.tsx";
import {
  ServiceErrorsAndIssuesTab,
  ServiceReleasesTab,
} from "./service-views/service-tabs.tsx";
import { SignalList } from "./signal-list.tsx";
import { useRange } from "#client/charts/use-range.ts";
import { HubBackLink } from "#client/back-link.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";
import type { ServiceDetail } from "#shared/ops-schema";

type ServiceTab = "overview" | "releases" | "investigate" | "issues";

function Facts({
  detail,
}: {
  readonly detail: ServiceDetail;
}): React.JSX.Element {
  const { service } = detail;
  const rows: [string, readonly string[]][] = [
    ["Namespaces", service.namespaces],
    ["Argo CD apps", service.argoApps],
    ["Errors projects", service.bugsinkProjects],
    ["Analytics sites", service.analyticsSites],
    ["Deploy variants", service.deploy.map((variant) => variant.name)],
  ];
  return (
    <Section title="Ownership & catalog">
      <div className="metadata">
        <dl>
          <div>
            <dt>Kind</dt>
            <dd>{service.kind}</dd>
          </div>
          <div>
            <dt>Package</dt>
            <dd className="mono">{service.package ?? "—"}</dd>
          </div>
          {rows.map(([label, values]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="mono">
                {values.length === 0 ? "—" : values.join(", ")}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}

function ServiceBody({
  detail,
}: {
  readonly detail: ServiceDetail;
}): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const [activeTab, setActiveTab] = useState<ServiceTab>("overview");
  const severity = worstSeverity(
    detail.signals.map((signal) => signal.severity),
  );
  const serviceTelemetry = renderEngineeringServiceView(
    detail.service.id,
    range,
  ) ??
    renderProductServiceView(detail.service.id, range) ??
    renderPlatformServiceView(detail.service.id, range) ?? (
      <UniversalServiceTelemetry detail={detail} range={range} />
    );

  return (
    <>
      <PageHeading
        lead={<HubBackLink to="/services" label="Services" />}
        title={detail.service.title}
        tabs={
          <Tabs<ServiceTab>
            label="Service sections"
            value={activeTab}
            onChange={setActiveTab}
            options={[
              { value: "overview", label: "Overview" },
              {
                value: "releases",
                label: "Releases & Config",
                count: detail.service.deploy.length,
              },
              { value: "investigate", label: "Investigate" },
              { value: "issues", label: "Errors & Issues" },
            ]}
          />
        }
      >
        <div className="platform-heading-actions">
          <ServiceConsoleLink serviceId={detail.service.id} />
          {activeTab === "overview" ? (
            <RangePicker value={range} onChange={setRange} />
          ) : null}
          <StatusGlyph
            severity={
              detail.snapshotGeneratedAt === null ? "unknown" : severity
            }
          />
        </div>
      </PageHeading>
      <p className="lede">
        {detail.snapshotGeneratedAt === null
          ? "No snapshot has been ingested yet."
          : `Signals from the snapshot generated ${age(detail.snapshotGeneratedAt)}.`}
      </p>

      {activeTab === "overview" ? (
        <>
          <section className="drill-links" aria-label="Drill down">
            {detail.links.map((link) => (
              <ExternalLinkButton key={link.url} link={link} />
            ))}
          </section>
          {serviceTelemetry}
          <div className="ui-columns">
            <div className="stack">
              <Section title="Signals">
                <SignalList
                  signals={detail.signals}
                  empty="No signals for this service."
                  label="Signals"
                  showService={false}
                />
              </Section>
              <DeliveryReadinessPanel detail={detail} />
              <Facts detail={detail} />
            </div>
            <Section title="What changed">
              <ChangeTimeline changes={detail.changes} showService={false} />
            </Section>
          </div>
        </>
      ) : null}

      {activeTab === "releases" ? <ServiceReleasesTab detail={detail} /> : null}

      {activeTab === "investigate" ? (
        <Section title="Investigate telemetry">
          <InvestigatePanel
            serviceId={detail.service.id}
            namespace={detail.service.namespaces[0]}
          />
        </Section>
      ) : null}

      {activeTab === "issues" ? (
        <ServiceErrorsAndIssuesTab detail={detail} />
      ) : null}
    </>
  );
}

export function ServicePage({
  id,
}: {
  readonly id: string;
}): React.JSX.Element {
  const detail = Loaded.fromQuery(useQuery(serviceQuery(id)));
  return (
    <main>
      <title>{`${id} · Hub`}</title>
      <LoadingBlock
        values={{ detail }}
        fallback={<State kind="loading">Loading service…</State>}
        renderError={(errors) => {
          const error = errors[0].error;
          return error instanceof OpsApiError &&
            error.code === "service_not_found" ? (
            <State kind="empty">
              No service <code>{id}</code> in the catalog.{" "}
              <RouterLink href="/services">All services</RouterLink>
            </State>
          ) : (
            <State kind="error">Service detail is unavailable.</State>
          );
        }}
      >
        {({ detail: value }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            <ServiceBody detail={value} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
