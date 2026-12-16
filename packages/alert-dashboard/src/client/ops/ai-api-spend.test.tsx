import { Temporal } from "@js-temporal/polyfill";
import { findSection } from "@shepherdjerred/ops-model/assemble.ts";
import { SignalSchema } from "@shepherdjerred/ops-model/snapshot.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaidApiSpendPanel, ProviderApiSpendPanel } from "./ai-api-spend.tsx";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";
import { fixtureApiSpendSignals } from "#test-fixtures/ops-snapshot-ai";

const NOW = "2026-09-24T12:00:00Z";

describe("AI API spend panels", () => {
  it("keeps paid charges, provider usage, credit debt, Codex estimate, and cap status distinct", () => {
    const { snapshot } = fixtureOpsIngest(NOW);
    const section = findSection(snapshot, "ai");

    const paidHtml = renderToStaticMarkup(
      <PaidApiSpendPanel section={section} />,
    );
    expect(paidHtml).toContain("$12.50");
    expect(paidHtml).toContain("of $50.00 budget");
    expect(paidHtml).toContain("warns at $40.00");

    const providerHtml = renderToStaticMarkup(
      <ProviderApiSpendPanel section={section} />,
    );
    expect(providerHtml).toContain("$44.30");
    expect(providerHtml).toContain("$155.70");
    expect(providerHtml).toContain("$62.00");
    expect(providerHtml).toContain("Exhausted");
    expect(providerHtml).toContain("Balance due: $0.19");
    expect(providerHtml).toContain("API-key Codex catalog estimate this month");
    expect(providerHtml).toContain("$8.25");
    expect(providerHtml).toContain("Provider billing accounts (3)");
    expect(providerHtml).toContain("Temporal / renovate-enrichment");
    expect(providerHtml).toContain("$18.65");
    expect(providerHtml).toContain("API-managed");
    expect(providerHtml).toContain("$3.60");
    expect(providerHtml).toContain("Console-verified");
    expect(providerHtml).toContain("Unset");
    expect(providerHtml).toContain("Unverified");
  });

  it("renders healthy provider credits without debt warnings when no balance is due", () => {
    const { snapshot } = fixtureOpsIngest(NOW);
    const base = findSection(snapshot, "ai");
    const healthySignals = fixtureApiSpendSignals(Temporal.Instant.from(NOW), {
      healthy: true,
    });
    const section = {
      ...base,
      signals: healthySignals.map((signal) => SignalSchema.parse(signal)),
    };

    const html = renderToStaticMarkup(
      <ProviderApiSpendPanel section={section} />,
    );
    expect(html).toContain("$138.00");
    expect(html).not.toContain("Exhausted");
    expect(html).not.toContain("Balance due:");
    expect(html).not.toContain("Unverified");
  });
});
