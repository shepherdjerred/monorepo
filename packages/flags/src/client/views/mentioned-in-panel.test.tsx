import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { MentionedInPanelView } from "./mentioned-in-panel.tsx";

describe("MentionedInPanelView", () => {
  test("renders linked refs and backlinks using EntityChip and RichText", () => {
    const html = renderToStaticMarkup(
      <MentionedInPanelView
        data={{
          deployment: "scout/prod",
          key: "dares_enabled",
          refs: ["AI-269"],
          items: [
            {
              identifier: "INC-45",
              kind: "incident",
              title: "Dares outage",
              status: "resolved",
              url: "https://hub.tailnet-1a49.ts.net/incidents/INC-45",
              reasons: ["mention"],
              snippet: "Mitigated alongside AI-269 and PR #6923.",
              updatedAt: "2026-12-22T12:00:00.000Z",
            },
          ],
          sources: [
            { source: "tracker-issues", status: "ok", items: [] },
            { source: "incidents", status: "ok", items: [] },
          ],
        }}
      />,
    );

    expect(html).toContain("Mentioned in");
    expect(html).toContain("AI-269");
    expect(html).toContain('data-entity-kind="incident"');
    expect(html).toContain("Incident INC-45");
    expect(html).toContain('data-entity-kind="pull-request"');
    expect(html).toContain("PR #6923");
    expect(html).not.toContain("Partial results");
  });

  test("shows warning banner and never shows empty state when an upstream source is unavailable", () => {
    const html = renderToStaticMarkup(
      <MentionedInPanelView
        data={{
          deployment: "scout/prod",
          key: "dares_enabled",
          refs: ["AI-269"],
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
    expect(html).not.toContain("No backlinks found");
    expect(html).not.toContain("No linked entity references");
  });

  test("shows unavailable warning banner and never shows empty state on query error", () => {
    const html = renderToStaticMarkup(
      <MentionedInPanelView error="network down" />,
    );

    expect(html).toContain("Unavailable");
    expect(html).toContain("network down");
    expect(html).not.toContain("No backlinks found");
  });

  test("shows empty state only when all sources are ok and there are no items", () => {
    const noRefsHtml = renderToStaticMarkup(
      <MentionedInPanelView
        data={{
          deployment: "scout/prod",
          key: "dares_enabled",
          refs: [],
          items: [],
          sources: [],
        }}
      />,
    );
    expect(noRefsHtml).toContain(
      "No linked entity references in flag inventory.",
    );

    const noMatchesHtml = renderToStaticMarkup(
      <MentionedInPanelView
        data={{
          deployment: "scout/prod",
          key: "dares_enabled",
          refs: ["AI-269"],
          items: [],
          sources: [{ source: "tracker-issues", status: "ok", items: [] }],
        }}
      />,
    );
    expect(noMatchesHtml).toContain(
      "No backlinks found for linked references.",
    );
  });
});
