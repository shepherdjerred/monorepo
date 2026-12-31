import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { ServerView } from "#src/components/server/server-view.tsx";
import {
  ServerGone,
  ServerUnavailable,
} from "#src/components/server/server-shell.tsx";
import { serverFixture } from "#src/lib/server/server-fixtures.ts";
import type { ServerPageData } from "#src/lib/server/server-page.ts";

function noop(): void {
  // The retry has nothing to do in a static render.
}

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

function text(html: string): string {
  return html
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/g, " ");
}

function view(overrides?: Partial<ServerPageData>): string {
  return render(<ServerView page={serverFixture(overrides)} links={[]} />);
}

describe("ServerView", () => {
  test("opens on the server, who leads it and where the viewer stands", () => {
    const words = text(view());
    expect(words).toContain("Rift Study Group");
    expect(words).toContain("RiverQuartz leads the server at Emerald I.");
    expect(words).toContain("9 players. You're 2nd, one division behind.");
  });

  test("links to what this person can open for the server, and nothing else", () => {
    const html = render(
      <ServerView
        page={serverFixture()}
        links={[{ label: "Manage server", to: "/g/1337623164146155593" }]}
      />,
    );
    expect(html).toContain('href="/g/1337623164146155593"');
    expect(view()).not.toContain("Manage server");
  });

  test("names every player in the hero, and links each to their page", () => {
    const html = view();
    expect(html).toContain('aria-label="Northstar (you), Emerald II"');
    expect(html).toContain('aria-label="Wick, Unranked"');
    expect(html).toContain('href="/players/7"');
  });

  test("the ladder opens on eight and has a See all for the rest", () => {
    const html = view();
    expect(text(html)).toContain("See all 9");
    expect(html).toContain("Lanternfish");
    // Wick is ninth: in the hero's crowd, not yet a ladder row.
    expect(html.match(/scout-friend-row"/g)).toHaveLength(8);
    expect(text(html)).toContain("Emerald II 64 LP");
  });

  test("a short ladder has no See all", () => {
    const ladder = serverFixture().ladder.slice(0, 3);
    expect(text(view({ ladder }))).not.toContain("See all");
  });

  test("marks the viewer in the ladder", () => {
    expect(view()).toContain('data-you="true"');
    expect(text(view())).toContain("You");
  });

  test("shows the week's awards as facts", () => {
    const words = text(view());
    expect(words).toContain("This week's awards");
    expect(words).toContain("Biggest climb Northstar, +63 LP");
    expect(words).toContain("Most games TidalWren, 23 games");
    expect(words).toContain("Longest streak Oakheart, 6 wins in a row");
    expect(words).toContain("Play of the week Quillon's pentakill as Yasuo");
  });

  test("hides an award nobody earned, and the heading when none were", () => {
    const awards = serverFixture().awards;
    const some = text(view({ awards: { ...awards, biggestClimb: null } }));
    expect(some).not.toContain("Biggest climb");
    expect(some).toContain("Most games");
    const none = text(
      view({
        awards: {
          biggestClimb: null,
          mostGames: null,
          longestStreak: null,
          playOfTheWeek: null,
        },
      }),
    );
    expect(none).not.toContain("This week's awards");
  });

  test("lists what the server plays, with each champion linked", () => {
    const html = view();
    expect(text(html)).toContain("What the server plays");
    expect(html).toContain('href="/champions/103"');
    expect(text(html)).toContain("Ahri");
    expect(text(html)).toContain("Jinx");
  });

  test("lists the best duos with games and wins, the viewer named first", () => {
    const words = text(view());
    expect(words).toContain("Best duos");
    expect(words).toContain("You and RiverQuartz 9 games together, won 6");
    expect(words).toContain("TidalWren and Oakheart 7 games together, won 5");
  });

  test("an empty server is its name and a head count, with no panels", () => {
    const words = text(
      view({
        ladder: [],
        awards: {
          biggestClimb: null,
          mostGames: null,
          longestStreak: null,
          playOfTheWeek: null,
        },
        duos: [],
        plays: { champions: [] },
      }),
    );
    expect(words).toContain("Rift Study Group");
    expect(words).toContain("No players yet.");
    expect(words).not.toContain("The ladder");
    expect(words).not.toContain("Best duos");
    expect(words).not.toContain("What the server plays");
  });
});

describe("server states", () => {
  test("a server that could not be loaded offers a retry", () => {
    const words = text(render(<ServerUnavailable onRetry={noop} links={[]} />));
    expect(words).toContain("This server could not be loaded");
    expect(words).toContain("Retry");
  });

  test("a server outside the viewer's reach says so", () => {
    expect(text(render(<ServerGone />))).toContain(
      "This server is not available",
    );
  });
});
