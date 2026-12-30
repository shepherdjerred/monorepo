import type { MonorepoFacet } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it, vi } from "vitest";

vi.mock("#client/theme.ts", () => ({
  useResolvedTheme: () => "light",
}));

const { CodeReviewPage } = await import("./code-review-page.tsx");
const {
  cooldownMonorepoFacet,
  renderSeededFacetRoute,
  requireFixtureFacet,
  unavailableMonorepoFacet,
} = await import("./facet-page-test-helpers.tsx");

function renderCodeReviewPage(url: string, data: MonorepoFacet | null): string {
  return renderSeededFacetRoute({
    key: "monorepo",
    url,
    data,
    children: <CodeReviewPage />,
  });
}

describe("CodeReviewPage", () => {
  it("renders a clean empty state when monorepo facet data is null", () => {
    const html = renderCodeReviewPage("/code-review", null);
    expect(html).toContain("<title>Code review · Hub</title>");
    expect(html).toContain(
      "No Monorepo workspace telemetry snapshot is stored yet.",
    );
  });

  it("renders an explicit empty state when code-review telemetry is absent", () => {
    const monorepo = requireFixtureFacet("monorepo");
    const html = renderCodeReviewPage("/code-review", {
      ...monorepo,
      codeReview: undefined,
    });
    expect(html).toContain("<title>Code review · Hub</title>");
    expect(html).toContain(
      "No code-review telemetry in the latest Monorepo snapshot yet.",
    );
    expect(html).not.toContain("PR code-review provider pool");
  });

  it("renders pool figures, gate outcomes, charts, and provider pool", () => {
    const monorepo = requireFixtureFacet("monorepo");
    const html = renderCodeReviewPage("/code-review?range=7d", monorepo);

    expect(html).toContain("<title>Code review · Hub</title>");
    expect(html).toContain("PR review providers &amp; usage");

    // Pool figures + gate outcomes
    expect(html).toContain('aria-label="7d ci/code-review gate outcomes"');
    expect(html).toContain("Active review pool");
    expect(html).toContain("Gate outcomes (7d)");
    expect(html).toContain("Blocking findings");
    expect(html).toContain("P0 veto");
    expect(html).toContain("Review withdrawn");
    expect(html).toContain("Provider and gate figures are 7-day aggregates");

    // Charts follow the range
    expect(html).toContain("Usage over time");
    expect(html).toContain("Code review assignments by provider");
    expect(html).toContain("Code review gate outcomes");

    // Provider pool table
    expect(html).toContain("Provider pool");
    expect(html).toContain("Refresh");
    expect(html).toContain("Copy coordinator CLI");
    expect(html).toContain("Search provider or status… (/)");
    expect(html).toContain("Filter providers by status");
    expect(html).toContain("CodeRabbit");
    expect(html).toContain("$0 free");
    expect(html).toContain("Paid exception");
    expect(html).toContain("22 ok · 2 timeout · 5 limited");
    // Completed share: 22 / (22 + 2 + 5) for CodeRabbit
    expect(html).toContain("76%");
    expect(html).toContain("Flags weights");
    expect(html).toContain("Coordinator workflow");
  });

  it("renders cooldown warnings and coordinator-unavailable states", () => {
    const monorepo = requireFixtureFacet("monorepo");
    const baseCodeReview = monorepo.codeReview;
    expect(baseCodeReview).toBeDefined();
    if (baseCodeReview === undefined) {
      return;
    }

    const cooldownHtml = renderCodeReviewPage(
      "/code-review",
      cooldownMonorepoFacet(monorepo),
    );
    expect(cooldownHtml).toContain("Cooldown · 19:45 UTC");
    expect(cooldownHtml).toContain("2 provider(s) cooling down");

    const unavailableHtml = renderCodeReviewPage(
      "/code-review",
      unavailableMonorepoFacet(monorepo),
    );
    expect(unavailableHtml).toContain("— / 2");
    expect(unavailableHtml).toContain("Coordinator state unavailable");
    expect(unavailableHtml).toContain("Unknown");
    // The cooling-down count is unknown too, not zero.
    expect(unavailableHtml).not.toContain("Providers in cooldown now");

    const disabledHtml = renderCodeReviewPage("/code-review", {
      ...monorepo,
      codeReview: { ...baseCodeReview, enabled: false },
    });
    expect(disabledHtml).toContain("Gate disabled in Flags");
  });
});
