import { LIVE_REGION_COUNT, LIVE_REGIONS } from "#src/lib/live-regions.ts";

const codes = LIVE_REGIONS.map((region) => `\`${region.code}\``).join(", ");

export const LLMS_TEXT = `# Scout for League of Legends

> Scout is an automated Discord bot and companion web platform for League of Legends servers. It tracks players from game start through post-game, posting pre-match cards, post-match scoreboard images, Arena placements, and server-wide competitions.

## Overview & Architecture

Scout combines automated Discord notifications with a web-first management dashboard (\`scout-for-lol.com/app/\`) and an embedded DuckDB analytics engine (ScoutQL).

* **Pre-match**: Automatically detects when tracked players start a match via Riot's Spectator-V5 API, rendering and posting a custom loading screen card with team compositions, summoner spells, and player ranks.
* **Post-match**: Within minutes of match completion, Scout fetches scoreboard data and renders a high-resolution recap card displaying team KDAs, gold, damage, CS, items, and LP gains/losses.
* **Web Dashboard**: Server managers configure channels, players, accounts, queue filters, competitions, and permissions on the web.

## Supported Game Modes & Queues

Scout tracks League of Legends games across ${LIVE_REGION_COUNT} Riot platform regions (${codes}), with teammate suggestions, per-channel queue filtering (track Solo/Flex/Clash and exclude ARAM), weekly reports, and a per-account switch that turns off the game posts a linked Riot account triggers:

* **Ranked Solo/Duo & Ranked Flex**: Pre-match and post-match cards with LP changes, promotions, and demotions.
* **Arena**: Post-match cards with team placements, items, and each player's augments.
* **ARAM**: Post-match cards with damage and builds.
* **League Classic (\`JADE\`)**: Pre-match cards with Classic champion art.
* **Rotating Game Modes**: Scout recognizes URF, ARURF, Brawl, and Doom Bots as queues you can filter.

Riot publishes no post-match results for League Classic, ARAM Mayhem, or ARAM Clash, so Scout posts no post-match card for them. Riot doesn't publish every Clash result, so some Clash games get none either.

## Discord Commands

Production Scout uses a focused set of slash commands, deferring detailed configuration to the web dashboard:

* \`/track <riot-id> <region> [alias]\` - Quickly track a player in the current Discord channel.
* \`/list\` - List all tracked players in the server.
* \`/setup\` - See the recommended setup flow.
* \`/help\` - Get help and see the commands.
* \`/status\` - Check Scout's connection status.
* \`/invite\` - Generate an invite link to add Scout to another Discord server.
* \`/docs\` - Open the official documentation site.
* \`/scout ask <question>\` - Ask a question about your server's recorded games with Explore.

## Guides & Comparisons

* [League of Legends Discord Bot](https://scout-for-lol.com/league-of-legends-discord-bot/): Overview of automatic pre-match and post-match Discord cards, teammate suggestions, queue filtering (Solo/Flex/Clash, exclude ARAM), weekly reports, and ${LIVE_REGION_COUNT} Riot regions.
* [Scout vs Zoe Alternative](https://scout-for-lol.com/compare/zoe-alternative/): Factual comparison for Discord servers evaluating Scout as a modern alternative to Zoe, covering friend suggestions, visual post-match cards, web + Discord setup, queue filters, weekly summaries, post controls, and Explore AI Q&A.
* [Getting Started](https://scout-for-lol.com/getting-started/): Step-by-step setup guide to connect Scout to your Discord server.

## Key Documentation

* [How Scout Works](https://scout-for-lol.com/docs/explanation/how-scout-works/): How Scout finds games and uses the Riot API.
* [Discord Commands Reference](https://scout-for-lol.com/docs/reference/discord-commands/): Full syntax and behavior of Discord slash commands.
* [Queues & Regions](https://scout-for-lol.com/docs/reference/queues-and-regions/): Recognized queues and regions.
* [Routing Notifications](https://scout-for-lol.com/docs/how-to/route-notifications/): How to route specific queues (e.g. Ranked vs. ARAM) to different Discord channels.
* [Track Arena Matches & Placements](https://scout-for-lol.com/docs/how-to/track-arena-matches/): How to set up Arena notifications.
* [Competitions & Leaderboards](https://scout-for-lol.com/docs/how-to/run-competitions/): Guide to configuring server-wide climb, win rate, and champion competitions.
* [ScoutQL Query Engine](https://scout-for-lol.com/docs/reference/scoutql/): Reference for querying the DuckDB report lake.
`;
