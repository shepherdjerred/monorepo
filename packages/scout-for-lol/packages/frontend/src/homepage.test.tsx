import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { HomeActivity } from "#src/components/home/home-activity.tsx";
import { HomeChampions } from "#src/components/home/home-champions.tsx";
import { HomeHero } from "#src/components/home/home-hero.tsx";
import { HomeProof } from "#src/components/home/home-proof.tsx";
import { InstallBand } from "#src/components/public/install-band.tsx";
import {
  EXAMPLE_DUOS,
  EXAMPLE_LADDER,
  EXAMPLE_SKY,
} from "#src/data/home-example.ts";
import {
  APP_LOGIN_URL,
  GET_STARTED_CLICK_EVENT,
} from "#src/lib/marketing-constants.ts";

const homepage = await Bun.file(
  new URL("pages/index.astro", import.meta.url),
).text();

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

function conversion(location: string): string {
  return `data-scout-conversion="${GET_STARTED_CLICK_EVENT}" data-scout-cta-location="${location}"`;
}

const CRESTS = {
  Emerald: "/emerald.webp",
  Gold: "/gold.webp",
  Platinum: "/platinum.webp",
};

describe("homepage", () => {
  test("keeps its title and description", () => {
    expect(homepage).toContain('title="Scout for League of Legends"');
    expect(homepage).toContain(
      'description="Get notified when your friends start League of Legends matches and get beautiful post-match reports delivered right to your Discord server."',
    );
  });

  test("tracks the two primary calls to action and sends them to sign in", () => {
    const hero = render(<HomeHero />);
    const install = render(<InstallBand location="home_final_cta" />);
    expect(hero).toContain(`href="${APP_LOGIN_URL}"`);
    // "Add to Discord" keeps the placement it had, so its history continues.
    expect(hero).toMatch(
      new RegExp(`${conversion("home_hero")}[^>]*>Add to Discord<`),
    );
    expect(hero).toMatch(
      new RegExp(`${conversion("home_hero_get_started")}[^>]*>Get started<`),
    );
    expect(install).toContain(`href="${APP_LOGIN_URL}"`);
    expect(install).toContain(conversion("home_final_cta"));
  });

  test("marks only Northstar as the reader", () => {
    expect(
      EXAMPLE_LADDER.filter((row) => row.you).map((row) => row.name),
    ).toEqual(["Northstar"]);
    expect(EXAMPLE_SKY.filter((row) => row.you).map((row) => row.id)).toEqual([
      "northstar",
    ]);
    for (const duo of EXAMPLE_DUOS) {
      expect(duo.you === true).toBe(duo.names.includes("Northstar"));
    }
    expect(
      render(<HomeActivity crests={CRESTS} />).match(
        /class="scout-standings-row" data-you="true"/g,
      ),
    ).toHaveLength(1);
  });

  test("shows the report picture with its renditions", () => {
    const html = render(
      <HomeProof report={{ src: "/report.png", srcSet: "/a.webp 640w" }} />,
    );
    expect(html).toContain('src="/report.png"');
    expect(html).toContain('srcSet="/a.webp 640w"');
  });

  test("links each champion to its page and counts them all", () => {
    const html = render(
      <HomeChampions
        champions={[{ id: 103, slug: "ahri", name: "Ahri" }]}
        total={2}
      />,
    );
    expect(html).toContain('href="/champions/ahri/"');
    expect(html).toContain("See all 2");
  });
});
