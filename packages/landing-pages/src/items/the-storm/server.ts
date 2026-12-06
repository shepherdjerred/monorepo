import forum from "../../../../storm-forum/config/forum.json";
import discordInvites from "../../../../the-storm/promotion/discord-invites.json";

const { java, bedrock } = forum.minecraft.connections;

// Addresses come from the forum's canonical connection data, and surface
// Discord invites come from `the-storm/promotion/discord-invites.json`.
// The server's Java version has no shared data file, so `astro.config.ts`
// checks it against the server image at build time.
export const server = {
  java: {
    address: java.address,
    // ViaBackwards admits clients older than the server's version.
    serverVersion: "26.3",
    versions: "26.3 & older",
    bestOn: "26.3",
  },
  // Bedrock support follows the live Geyser build, so the page names no number.
  bedrock: {
    address: bedrock.host,
    port: String(bedrock.port),
    version: "latest version",
  },
  discord: {
    landing: discordInvites.surfaces["landing-paid"].url,
    about: discordInvites.surfaces["join-page"].url,
  },
  joinGuide: "https://docs.ts-mc.net/join/",
  // Consoles have no Add Server button; BedrockConnect's DNS method stands in.
  // The docs join page lists the same addresses, and the build checks they match.
  bedrockConnect: {
    url: "https://github.com/Pugmatt/BedrockConnect",
    switchXboxDns: "104.238.130.180",
    playStationDns: "45.55.68.52",
    secondaryDns: "8.8.8.8",
  },
  docs: "https://docs.ts-mc.net/",
  forum: "https://ts-mc.net/",
  map: "https://bluemap.ts-mc.net/",
  stats: "https://stats.ts-mc.net/",
  about: "/the-storm/about/",
  // The about page's own address: the static-site origin serves it at the root
  // of join.ts-mc.net with HTTP 200, so this is its canonical URL.
  aboutUrl: "https://join.ts-mc.net/",
  join: "#join",
  consoles: "#consoles",
  guides: {
    firstSession: "https://docs.ts-mc.net/getting-started/",
    vanilla: "https://docs.ts-mc.net/survival/vanilla-differences/",
    camps: "https://docs.ts-mc.net/homes/camps-and-towns/",
    locks: "https://docs.ts-mc.net/homes/locks/",
    pvp: "https://docs.ts-mc.net/survival/pvp/",
    graves: "https://docs.ts-mc.net/survival/graves/",
    worlds: "https://docs.ts-mc.net/survival/worlds/",
    games: "https://docs.ts-mc.net/search-and-destroy/",
    norms: "https://docs.ts-mc.net/norms/",
  },
} as const;
