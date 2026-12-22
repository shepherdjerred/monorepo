import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildChangelogEntry,
  type ChangelogEntry,
} from "./changelog-builder.tsx";
import { legacyChangelogEntries } from "./changelog-legacy.tsx";
import { newScoutChangelogEntry } from "./changelog-new-scout.ts";

export function renderChangelogToHtml(content: ReactNode): string {
  return renderToStaticMarkup(content);
}

export const changelog: ChangelogEntry[] = [
  buildChangelogEntry({
    date: "2026 12 21",
    banner: "Updated for League patch 26.24",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.24",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.24 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-24-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 11 19",
    banner: "Updated for League patch 26.23",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.23",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.23 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-23-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 11 11",
    banner: "Updated for League patch 26.22",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.22",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.22 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-22-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 10 08",
    banner: "Updated for League patch 26.20",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.20",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.20 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-20-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 09 24",
    banner: "Updated for League patch 26.19",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.19",
          "League Classic adds Fizz, Graves, Nami, and Nautilus, plus the returning items Cloak and Dagger, Moonflair Spellblade, and Zz'Rot Portal.",
          "Arena adds 13 new Augments (including Hellbent, Shark Bait, Surge Field, Titan's Resolve, Death Dealer, and Got That Dog In Em) and three new Guests of Honor: Ivern, Senna, and Thresh.",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.19 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-19-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 09 13",
    banner: "In beta: Explore, player profiles, Hall of Fame, and Hey Scout",
    sections: [
      {
        title: "In beta, on selected servers",
        color: "yellow",
        items: [
          "Scout Explore: ask about your matches in plain language and get charts, tables, and match cards back",
          "Player profiles: accounts, rank, champion performance, and match history for every tracked player",
          "Hall of Fame: your server's best games, kept as records and announced the moment one breaks",
          "Community challenges: turn a goal like winning on every champion into a challenge Scout tracks for you",
          "Dares: dare someone to pull something off, and Scout calls it the moment they do",
          'Hey Scout: say "Hey Scout" in voice chat and ask a question mid-game',
        ],
      },
      {
        title: "For everyone",
        color: "indigo",
        items: [
          "A cleaner app throughout, and more reliable match tracking behind it",
        ],
      },
    ],
  }),
  buildChangelogEntry({
    date: "2026 09 10",
    banner: "Updated for League patch 26.18",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.18",
          "League Classic adds Fiora, Galio, Poppy, Shyvana, and Xin Zhao in their old-school kits.",
          "ARAM Mayhem Augment pools reworked with new exclusion filters so champions get more relevant Augment offers.",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.18 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-18-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 09 07",
    banner: "Updated for League patch 26.17",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.17",
          "ARAM: Mayhem adds new fighter Augments Ultra Hydra and Upgrade Death's Dance; Double Tap moves to Prismatic and Upgrade Infinity Edge loses its crit chance.",
          "League Classic adds Champion and Role swapping in Champion Select plus the first in-client Council vote.",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.17 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-17-notes",
    },
  }),
  newScoutChangelogEntry,
  buildChangelogEntry({
    date: "2026 08 18",
    banner: "Scout Explore beta preview",
    sections: [
      {
        title: "Explore",
        color: "blue",
        items: [
          "Selected beta servers can use /scout ask for a private, saved answer about Scout's match data",
          "Open the conversation in web Explore for follow-ups, or post the frozen question, answer, caveats, and chart to the channel",
        ],
      },
    ],
  }),
  buildChangelogEntry({
    date: "2026 08 15",
    banner: "Updated for League patch 26.16",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.16",
          "League Classic adds Akali, Kennen and Shen with their original ability kits.",
          "Bravery Arena returns on a weekly Wednesday schedule with Bravery and Crowd Favorites queues.",
          "Arena and ARAM: Mayhem augment pools updated, including new Upgrade Sundered Sky and Upgrade Ravenous Hydra augments.",
          "Bot lane rebalanced across supports, marksmen and AD fighter items.",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.16 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-16-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 07 29",
    banner: "Updated for League patch 26.15",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.15",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.15 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-15-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 07 25",
    banner: "Ranked report redesign and delegated dashboard roles",
    sections: [
      {
        title: "Post-Match Reports",
        color: "green",
        items: [
          "Ranked solo/duo and flex matches now post as one of two splash-art designs — a wide cinematic banner or a square squad card — with champion splash art, KDA and LP, rank badges, a per-player letter grade, and an MVP call-out",
          "Reports cover 1–10 tracked players in a game, grouped into squads",
          "Champion names now display consistently across Discord, the dashboard, and reports (e.g. Wukong, not MonkeyKing)",
        ],
      },
      {
        title: "Access Control",
        color: "indigo",
        items: [
          "Delegate dashboard access with roles — assign members Viewer, Manager, or Admin (or a custom permission set) so non-admins can manage subscriptions, players, competitions, or reports without full server admin",
        ],
      },
    ],
  }),
  buildChangelogEntry({
    date: "2026 07 19",
    banner: "Updated for League patch 26.14",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.14",
          "Enchanter supports plus several mid- and top-lane champions were rebalanced — reports use the new patch data",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.14 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-14-notes",
    },
  }),
  buildChangelogEntry({
    date: "2026 07 12",
    banner: "Bigger report analytics and a smarter report builder",
    sections: [
      {
        title: "Reports",
        color: "yellow",
        items: [
          "Report queries can now do real analytics — math and aggregate expressions (per-game, per-minute, rounding), grouping by up to two dimensions with day/week/month time buckets, and many more metrics across economy, farming, damage, vision, objectives, and Arena",
          "Seven new chart types — stacked bar, area, donut, scatter, heatmap, radar, and KPI cards — with themes, palettes, and custom colors, plus 23 ready-made presets",
          "A cleaner report builder: a point-and-click Data Explorer, champion-name filters, and full custom scheduling with a timezone picker and next-run preview — plus live AI-draft preview with visible AI credits on selected beta servers",
        ],
      },
      {
        title: "Subscriptions",
        color: "teal",
        items: [
          "Filter each subscription by queue type — get pinged only for the queues you care about (e.g. ranked only), set per subscription on Discord or in bulk per channel from the dashboard",
          "Mute a subscription to silence its match pings without deleting it",
          "Group win-rate reports for any squad of 2–5, plus Arena subteams",
        ],
      },
      {
        title: "Arena",
        color: "purple",
        items: [
          "Arena games are correctly detected and reported again after Riot moved the queue",
        ],
      },
    ],
  }),
  buildChangelogEntry({
    date: "2026 06 28",
    banner: "Updated for League patch 26.13",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Champion, item, summoner spell, and rune data refreshed for League patch 26.13",
          "New champion Locke, the Ashen Exorcist, is supported in reports and prematch",
          "Ranked 5v5 returns for a limited-time run with Tournament Draft",
          "Champion balance shifted across several picks — reports reflect the latest patch",
        ],
      },
    ],
    link: {
      label: "Read Riot's full Patch 26.13 notes",
      href: "https://www.leagueoflegends.com/en-us/news/game-updates/league-of-legends-patch-26-13-notes/",
    },
  }),
  buildChangelogEntry({
    date: "2026 06 26",
    banner: "Ranked 5v5 and new champions supported",
    sections: [
      {
        title: "Game Data",
        color: "indigo",
        items: [
          "Ranked 5v5 matches are detected and reported, including the Tournament Draft return",
          "New champions are picked up automatically from Riot's data, so reports and prematch never miss a just-released champion",
        ],
      },
    ],
  }),
  buildChangelogEntry({
    date: "2026 06 19",
    banner: "The Scout web dashboard is now the easiest way to run everything",
    sections: [
      {
        title: "Web Dashboard",
        color: "blue",
        items: [
          "A guided first-run wizard walks new admins through installing Scout, understanding players and subscriptions, subscribing to themselves, adding friends, and creating a first report or competition",
          "Manage everything from the browser — subscriptions, players and linked Riot accounts (with typeahead Riot-ID search), competitions with standings and charts, and scheduled reports with run history. Slash commands are now optional",
        ],
      },
      {
        title: "Report Query Studio",
        color: "purple",
        items: [
          "Build custom report queries in a full code editor with syntax highlighting, autocomplete, hover docs, and live error underlining, plus in-app query documentation",
          "Control a report's display right in the query with a RENDER clause — pick the chart type, metric, title, and axis labels — and preview the exact chart before saving",
        ],
      },
    ],
  }),
  ...legacyChangelogEntries,
];

export function formatChangelogDate(entry: ChangelogEntry): string {
  const { year, month, day } = entry.formatted;
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}
