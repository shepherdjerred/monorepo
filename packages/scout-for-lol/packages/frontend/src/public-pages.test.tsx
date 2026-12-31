import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { GettingStarted } from "#src/components/public/getting-started.tsx";
import { Support } from "#src/components/public/support.tsx";
import { WhatsNew } from "#src/components/public/whats-new.tsx";
import { buildChangelogEntry } from "#src/data/changelog-builder.tsx";
import { changelog } from "#src/data/changelog.tsx";

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function entryWith(banner: string) {
  return buildChangelogEntry({
    date: "2026 01 01",
    banner,
    sections: [{ title: "Game Data", color: "indigo", items: ["x"] }],
  });
}

describe("what's new", () => {
  test("tells a patch refresh from a release by its banner", () => {
    expect(entryWith("Updated for League patch 26.24").patch).toBe("26.24");
    expect(entryWith("A new Scout").patch).toBeUndefined();
  });

  test("keeps every change on the page", () => {
    const html = render(<WhatsNew entries={changelog} />);
    for (const entry of changelog) {
      expect(html).toContain(render(<>{entry.text}</>));
    }
    expect(html).toContain('data-scout-cta-location="whatsnew"');
  });
});

describe("getting started", () => {
  test("offers Scout under the existing placement", () => {
    const html = render(<GettingStarted />);
    expect(html).toContain("Three steps to your first post");
    expect(html).toContain('data-scout-cta-location="getting-started"');
    expect(html).toContain('data-scout-conversion="get_started_click"');
  });
});

describe("support", () => {
  test("keeps both ways of reaching the team", () => {
    const html = render(<Support />);
    expect(html).toContain('href="https://discord.gg/qmRewyHXFE"');
    expect(html).toMatch(/href="[^"]*\/app\/feedback"/);
    expect(html).toContain("Contact Scout");
  });
});
