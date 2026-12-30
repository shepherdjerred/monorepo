import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoardBacklinksView } from "./board-backlinks.tsx";

describe("BoardBacklinksView", () => {
  it("renders EntityChip links and RichText snippets for backlinks", () => {
    const html = renderToStaticMarkup(
      <BoardBacklinksView
        data={{
          slug: "plan-review",
          refs: ["AI-2042"],
          items: [
            {
              identifier: "INC-42",
              kind: "incident",
              title: "Redis failover degraded",
              status: "mitigated",
              url: `${APP_HOSTS.hub}/incidents/INC-42`,
              reasons: ["mention"],
              snippet: "Investigated alongside AI-2042 & <script>x</script>",
              updatedAt: "2026-12-29T12:00:00.000Z",
            },
          ],
          sources: [{ source: "incidents", status: "ok", items: [] }],
        }}
      />,
    );

    expect(html).toContain("Mentioned in");
    expect(html).toContain(`href="${APP_HOSTS.tracker}/issues/AI-2042"`);
    expect(html).toContain(`href="${APP_HOSTS.hub}/incidents/INC-42"`);
    expect(html).toContain("Incident INC-42");
    expect(html).toContain("Redis failover degraded");
    expect(html).toContain("mitigated");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });

  it("surfaces unavailable sources explicitly and never shows the empty state", () => {
    const html = renderToStaticMarkup(
      <BoardBacklinksView
        data={{
          slug: "plan-review",
          refs: ["AI-2042"],
          items: [],
          sources: [
            {
              source: "incidents",
              status: "unavailable",
              error: "Timed out after 2500ms",
              items: [],
            },
          ],
        }}
      />,
    );

    expect(html).toContain("Partial results");
    expect(html).toContain("incidents (Timed out after 2500ms)");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("surfaces query errors as unavailable without showing the empty state", () => {
    const html = renderToStaticMarkup(
      <BoardBacklinksView error="Network error" />,
    );

    expect(html).toContain("Unavailable");
    expect(html).toContain("Backlink lookup failed: Network error");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("shows empty state only when no sources are unavailable and no error occurred", () => {
    const html = renderToStaticMarkup(
      <BoardBacklinksView
        data={{
          slug: "plan-review",
          refs: [],
          items: [],
          sources: [],
        }}
      />,
    );

    expect(html).toContain("Not mentioned elsewhere yet.");
  });
});
