import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept, everythingExceptCommandErrors } from "./layers.ts";

/** The playback machine, and what finds and describes the media it plays. */
export const media = {
  boundaries: [
    {
      name: "machine-does-not-depend-on-transports",
      comment:
        "The playback machine decides what should be playing. It is driven by a transport and " +
        "never the other way round, which is what lets the e2e harness and the voice assistant " +
        "run it without a Discord gateway. Reaching into a transport also drags discord.js into " +
        "the state machine. Project a view from `machine/view.ts` and let the transport render it.",
      from: "machine",
      to: everythingExcept(
        "machine",
        "metadata",
        "moderation",
        "sources",
        "sports",
        "streamer",
        "types",
        "util",
      ),
    },
    {
      name: "sources-do-not-know-who-asked",
      comment:
        "Resolving a source gives the same media for a slash command, a voice request, a station " +
        "or a resumed queue, so it must not import any of them.",
      from: "sources",
      to: everythingExceptCommandErrors(
        "sources",
        "config",
        "machine",
        "metadata",
        "moderation",
        "music",
        "observability",
        "sports",
        "streamer",
        "util",
      ),
    },
    {
      name: "sports-do-not-depend-on-playback-control",
      comment:
        "Sports finds events, prepares their streams and says when one starts. The session decides " +
        "whether to play it and passes in what a schedule needs, so sports must not reach a " +
        "session, streamer or transport.",
      from: "sports",
      to: everythingExceptCommandErrors(
        "sports",
        "config",
        "discovery",
        "machine",
        "sources",
        "types",
        "util",
      ),
    },
    {
      name: "music-does-not-depend-on-playback",
      comment:
        "Catalog search, playlists and imports work with nothing playing: the web remote uses them " +
        "without a session. A command queues what they return.",
      from: "music",
      to: everythingExceptCommandErrors(
        "music",
        "discovery",
        "observability",
        "sources",
        "util",
      ),
    },
    {
      name: "metadata-only-describes-media",
      comment:
        "Plex and TMDB lookups add titles and artwork to a known item. They must not depend on " +
        "the player, history or page that shows the result.",
      from: "metadata",
      to: everythingExcept("metadata", "music", "sources", "sports", "util"),
    },
    {
      name: "discovery-only-ranks-candidates",
      comment:
        "Discovery ranks what to play from the library, search results and watch history. " +
        "Commands, stations and the web call it, and play what it returns.",
      from: "discovery",
      to: everythingExcept("discovery", "history", "sources"),
    },
    {
      name: "history-does-not-depend-on-playback",
      comment:
        "History stores what was played and derives taste from it. The caller records a play after " +
        "it happens, so history must not observe the machine, a session or a transport.",
      from: "history",
      to: everythingExcept(
        "history",
        "discovery",
        "moderation",
        "music",
        "sources",
        "sports",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
