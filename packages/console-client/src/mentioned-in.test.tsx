import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MentionedInSection } from "./mentioned-in.tsx";

describe("MentionedInSection", () => {
  it("renders loading state before initial data arrives", () => {
    const html = renderToStaticMarkup(
      <MentionedInSection currentApp="delivery" isPending />,
    );
    expect(html).toContain("Mentioned in");
    expect(html).toContain("Checking mentions…");
  });

  it("renders empty state only when no sources are unavailable", () => {
    const html = renderToStaticMarkup(
      <MentionedInSection
        currentApp="delivery"
        mentions={{
          refs: [],
          items: [],
          sources: [{ source: "tracker", status: "ok" }],
        }}
      />,
    );
    expect(html).toContain("Not mentioned elsewhere yet.");
  });

  it("never renders empty state when an upstream source is unavailable", () => {
    const html = renderToStaticMarkup(
      <MentionedInSection
        currentApp="delivery"
        mentions={{
          refs: ["AI-123"],
          items: [],
          sources: [
            {
              source: "tracker",
              status: "unavailable",
              error: "Timed out after 2500ms",
            },
          ],
        }}
      />,
    );
    expect(html).toContain("Partial results");
    expect(html).toContain("tracker (Timed out after 2500ms)");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("never renders empty state when the backlink query fails", () => {
    const html = renderToStaticMarkup(
      <MentionedInSection currentApp="delivery" failureMessage="HTTP 503" />,
    );
    expect(html).toContain("Unavailable");
    expect(html).toContain("Backlink lookup failed: HTTP 503");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });

  it("renders referenced EntityChips, backlink items, and RichText snippets", () => {
    const html = renderToStaticMarkup(
      <MentionedInSection
        currentApp="delivery"
        mentions={{
          refs: ["AI-123", "shepherdjerred/monorepo#7845"],
          items: [
            {
              identifier: "INC-42",
              kind: "incident",
              title: "Deploy stall",
              status: "mitigated",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-42",
              reasons: ["mention", "link"],
              snippet: "Fixed by PR #7845 and AI-123",
              updatedAt: "2026-10-22T09:00:00.000Z",
            },
          ],
          sources: [
            { source: "tracker", status: "ok" },
            { source: "incidents", status: "ok" },
          ],
        }}
      />,
    );
    expect(html).toContain("AI-123");
    expect(html).toContain("PR #7845");
    expect(html).toContain("Incident INC-42");
    expect(html).toContain("Deploy stall");
    expect(html).toContain("mitigated");
    expect(html).toContain("Fixed by");
    expect(html).not.toContain("Not mentioned elsewhere yet.");
  });
});
