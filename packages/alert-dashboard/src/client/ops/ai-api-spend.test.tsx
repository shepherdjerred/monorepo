import { Temporal } from "@js-temporal/polyfill";
import { findSection } from "@shepherdjerred/ops-model/assemble.ts";
import { SignalSchema } from "@shepherdjerred/ops-model/snapshot.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PaidApiSpendPanel, ProviderApiSpendPanel } from "./ai-api-spend.tsx";
import { fixtureOpsIngest } from "#test-fixtures/ops-snapshot";
import { fixtureApiSpendSignals } from "#test-fixtures/ops-snapshot-ai";

const NOW = "2026-09-24T12:00:00Z";

function rowHtml(html: string, rowHeader: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map(
    (match) => match[0],
  );
  const matched = rows.find((row) =>
    row.includes(`<th scope="row">${rowHeader}</th>`),
  );
  if (matched === undefined) {
    throw new Error(`Expected table row for ${rowHeader}`);
  }
  return matched;
}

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
    const openAiRow = rowHtml(providerHtml, "OpenAI");
    expect(openAiRow).toContain("$44.30");
    expect(openAiRow).toContain("$155.70");
    expect(openAiRow).toContain("$0.00");
    expect(openAiRow).not.toContain("Balance due:");

    const anthropicRow = rowHtml(providerHtml, "Anthropic");
    expect(anthropicRow).toContain("$62.00");
    expect(anthropicRow).toContain("Exhausted");
    expect(anthropicRow).toContain("Balance due: $0.19");

    expect(providerHtml).toContain("API-key Codex catalog estimate this month");
    expect(providerHtml).toContain("$8.25");
    expect(providerHtml).toContain("Provider billing accounts (3)");

    const renovateRow = rowHtml(providerHtml, "Temporal / renovate-enrichment");
    expect(renovateRow).toContain("<td>OpenAI</td>");
    expect(renovateRow).toContain("$11.35");
    expect(renovateRow).toContain("$30.00");
    expect(renovateRow).toContain("$18.65");
    expect(renovateRow).toContain("API-managed");

    const prodRow = rowHtml(providerHtml, "prod");
    expect(prodRow).toContain("<td>Anthropic</td>");
    expect(prodRow).toContain("$6.40");
    expect(prodRow).toContain("$10.00");
    expect(prodRow).toContain("$3.60");
    expect(prodRow).toContain("Console-verified");

    const defaultRow = rowHtml(providerHtml, "default");
    expect(defaultRow).toContain("<td>Anthropic</td>");
    expect(defaultRow).toContain("$55.60");
    expect(defaultRow).toContain("Unset");
    expect(defaultRow).toContain("Unverified");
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
    const anthropicRow = rowHtml(html, "Anthropic");
    expect(anthropicRow).toContain("$138.00");
    expect(anthropicRow).not.toContain("Exhausted");
    expect(anthropicRow).not.toContain("Balance due:");
    expect(html).not.toContain("Unverified");
  });
});
