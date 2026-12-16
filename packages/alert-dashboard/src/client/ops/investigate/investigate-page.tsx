import { Section } from "@shepherdjerred/console-ui";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { useState } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { InvestigatePanel } from "./investigate-panel.tsx";

const catalog = new ServiceIndex();

/**
 * Interactive PromQL / LogQL / TraceQL investigation workspace with range
 * brush-to-zoom synchronization and Grafana Explore handoff.
 */
export function InvestigatePage(): React.JSX.Element {
  const [serviceId, setServiceId] = useState<string>("");
  const selectedService =
    serviceId === "" ? undefined : catalog.byId(serviceId);

  return (
    <main className="inv-page">
      <title>Investigate · Hub</title>
      <PageHeading
        title="Investigate"
        meta="Interactive Prometheus, Loki, and Tempo exploration with synchronized time range."
      >
        <select
          className="inv-select"
          aria-label="Filter by service"
          value={serviceId}
          onChange={(event) => {
            setServiceId(event.target.value);
          }}
        >
          <option value="">All services</option>
          {catalog.services.map((service) => (
            <option key={service.id} value={service.id}>
              {service.title} ({service.id})
            </option>
          ))}
        </select>
      </PageHeading>
      <Section title="Telemetry">
        <InvestigatePanel
          key={serviceId}
          serviceId={selectedService?.id}
          namespace={selectedService?.namespaces[0]}
        />
      </Section>
    </main>
  );
}
