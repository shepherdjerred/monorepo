import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  openSite,
  type SiteAnswers,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";

const player = {
  uuid: "57040000-0000-4000-8000-000000000001",
  name: "Tester1",
  skinHash: null,
};

const STARGATES = {
  total: 4,
  trips: [{ from: "frontier", to: "world", trips: 12 }],
  newest: [
    { network: "harbor", builder: player, builtAt: "2026-12-12T20:00:00Z" },
  ],
  networkCount: 2,
  networks: [
    { name: "harbor", town: "Exampleton", gates: 2 },
    { name: "spur", town: null, gates: 1 },
  ],
  builders: [
    { player, level: 3, gates: 2 },
    {
      player: {
        uuid: "57040000-0000-4000-8000-000000000002",
        name: "Tester2",
        skinHash: null,
      },
      level: 0,
      gates: 2,
    },
  ],
};

const ANSWERS: SiteAnswers = {
  "/api/v1/perks/tracks": {
    body: {
      players: [
        {
          player,
          primary: "mechanic",
          levels: { shopkeeper: 0, mechanic: 3, spellcaster: 0, governor: 1 },
        },
      ],
      spend: { days: [{ day: "2026-12-08", spent: 200 }], total: 200 },
    },
  },
  "/api/v1/perks/usage": {
    body: {
      shops: { trades: 4, crystals: 90 },
      land: { towns: 2, claimed: 24 },
    },
  },
  "/api/v1/perks/skills": {
    body: {
      skills: [
        { skill: "mining", best: { player, level: 260 } },
        { skill: "cooking", best: null },
      ],
    },
  },
  "/api/v1/perks/skills/mining": {
    body: {
      best: [{ player, level: 260 }],
      mastery: { players: 1, tiers: [0, 0, 0, 1, 0, 0, 0] },
      reached: [25, 50, 100, 150, 250, 400, 500, 600].map((level) => ({
        level,
        players: level <= 260 ? 1 : 0,
      })),
    },
  },
  "/api/v1/perks/stargates": { body: STARGATES },
};

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const region = (name: string) =>
  page.getByRole("region", { name, exact: true });

test("the whole page shows the tracks and who has them", async () => {
  await openSite("/perks", { answers: ANSWERS });
  await expect.element(heading("Perks")).toBeVisible();
  await expect
    .element(region("Tracks"))
    .toMatchTextContent(/Mechanic1 player · highest level III/u);
  await expect.element(region("Who has what")).toMatchTextContent(/Tester1/u);
  await expect.element(region("Perks in use")).toBeVisible();
  await expect
    .element(page.getByText("200 since 2026.", { exact: false }))
    .toBeVisible();
  await expect
    .element(region("Skills"))
    .toMatchTextContent(/Mining260Tester1/u);
  await expectAccessible();
});

test("a skill page shows the best, and each perk with who reached it", async () => {
  await openSite("/perks/mining", { answers: ANSWERS });
  await expect.element(heading("Mining")).toBeVisible();
  await expect
    .element(region("Best at mining"))
    .toMatchTextContent(/Journeyman 260/u);
  await expect
    .element(region("Always on"))
    .toMatchTextContent(/Deep Vein Mastery.*Level 400Nobody yet/u);
  await expect
    .element(region("Specializations"))
    .toMatchTextContent(/First, at level 1501 player can choose/u);
  await expectAccessible();
});

test("a track page shows what each level unlocks and who has it", async () => {
  await openSite("/perks/mechanic", { answers: ANSWERS, mode: "dark" });
  await expect.element(heading("Mechanic")).toBeVisible();
  const levels = region("What each level unlocks");
  await expect.element(levels).toMatchTextContent(/Build switches\./u);
  await expect.element(levels).toMatchTextContent(/Nobody yet/u);
  await expect.element(region("In use")).toMatchTextContent(/Stargates4/u);
  await expectAccessible();
});

test("Stargates show gates, trips between worlds and limits", async () => {
  await openSite("/perks#stargates", { answers: ANSWERS });
  await expect.element(heading("Stargates")).toBeVisible();
  await expect
    .element(region("Gates owned, against the limit"))
    .toMatchTextContent(/Mechanic III2 of 2.*Tester22 gates/u);
  await expect
    .element(region("Between worlds, last 7 days"))
    .toMatchTextContent(/Frontier to Hearthland \(Spawn\)12/u);
  await expect
    .element(region("Newest gate in 1 network"))
    .toMatchTextContent(/harbor.*Tester1.*Dec 12, 2026/u);
  await expect
    .element(region("Networks"))
    .toMatchTextContent(/harbor.*Exampleton.*2 gates.*spur.*Public.*1 gate/u);
  await expectAccessible();
});

test("the heading shows when nothing can be read", async () => {
  await openSite("/perks");
  await expect.element(heading("Perks")).toBeVisible();
  await expect.element(page.getByRole("alert").first()).toBeVisible();
});

test("a long network name wraps instead of pushing its gate count out", async () => {
  await page.viewport(390, 844);
  const name = "Harbor".repeat(20);
  await openSite("/perks#stargates", {
    answers: {
      ...ANSWERS,
      "/api/v1/perks/stargates": {
        body: {
          ...STARGATES,
          networks: [{ name, town: null, gates: 7 }],
          networkCount: 1,
        },
      },
    },
  });
  await expect.element(region("Networks")).toBeVisible();
  const count = () =>
    region("Networks").element().querySelector(".statsRows b");
  await expect
    .poll(() => count()?.getBoundingClientRect().right)
    .toBeLessThanOrEqual(
      region("Networks").element().getBoundingClientRect().right,
    );
});
