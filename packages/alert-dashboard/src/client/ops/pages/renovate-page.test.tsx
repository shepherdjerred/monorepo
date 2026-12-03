import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it, vi } from "vitest";

vi.mock("#client/theme.ts", () => ({
  useResolvedTheme: () => "light",
}));

const { renderSeededFacetRoute, requireFixtureFacet } =
  await import("./facet-page-test-helpers.tsx");
const { RenovatePage } = await import("./renovate-page.tsx");

function renderPage(url: string, data: RenovateFacet | null): string {
  return renderSeededFacetRoute({
    key: "renovate",
    url,
    data,
    children: <RenovatePage />,
  });
}

describe("Renovate dependency page", () => {
  it("waits for the first successful scan and still displays older rows", () => {
    const empty = renderPage("/renovate", null);
    expect(empty).toContain("No dependency snapshot is stored yet.");

    const fixture = requireFixtureFacet("renovate");
    const beforeScan = renderPage("/renovate", {
      ...fixture,
      ranking: undefined,
      latestAttempt: fixture.ranking?.latestAttempt,
    });
    expect(beforeScan).toContain(
      "No successful dependency scan has been recorded yet.",
    );
    expect(beforeScan).toContain("Latest scan failed");
    expect(beforeScan).toContain("Previous dependency snapshot");
    expect(beforeScan).toContain("Half-upgrade");
  });

  it("reports scan health and policy beside the authoritative queue", () => {
    const html = renderPage("/renovate", requireFixtureFacet("renovate"));
    expect(html).toContain("<title>Renovate · Hub</title>");
    expect(html).toContain("Ranked dependency queue");
    expect(html).toContain("Latest scan failed");
    expect(html).toContain("The CLI lookup timed out.");
    expect(html).toContain("Last usable scan");
    expect(html).toContain("Partial lookup");
    expect(html).toContain(
      "Docker Hub rate limited a lookup for library/postgres.",
    );
    expect(html).toContain("Deprecated dependencies");
    expect(html).toContain("The Corretto rule owns this pin.");
    expect(html).toContain("PR #5165");
    expect(html).not.toContain("Pending approval");
    expect(html).not.toContain("Previous dependency snapshot");
  });

  it("shows exact release-note evidence and deployed version for the expanded candidate", () => {
    const html = renderPage(
      "/renovate?expand=Hono,Prisma,Vitest",
      requireFixtureFacet("renovate"),
    );
    expect(html).toContain("4.12.18 → 4.13.0");
    expect(html).toContain("Deployed <code>4.12.15</code>");
    expect(html).toContain(
      "Custom streaming adapters must pass an abort signal.",
    );
    expect(html).toContain("Check golink’s request cancellation tests.");
    expect(html).toContain("Release notes 1");
    expect(html).toContain("Partial release evidence");
    expect(html).toContain("Release evidence unavailable");
    expect(html).toContain("Summary pending");
    expect(html).not.toContain("No breaking changes");
  });
});
