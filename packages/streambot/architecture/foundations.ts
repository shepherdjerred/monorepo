import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** What the shared bottom of the package and its process-wide services may import. */
export const foundations = {
  boundaries: [
    {
      name: "util-is-a-leaf",
      comment:
        "`util/` is errors, logging, URL checks and timecode formatting: the bottom of the graph, " +
        "imported by everything. Anything it imports becomes a dependency of every module in the package.",
      from: "util",
      to: everythingExcept("util"),
    },
    {
      name: "types-is-a-leaf",
      comment:
        "`types/` declares identifiers and nothing else. It has no imports at all, which is what " +
        "lets any layer name a UserId without acquiring a dependency on that layer's neighbours.",
      from: "types",
      to: everythingExcept("types"),
    },
    {
      name: "config-does-not-depend-on-its-readers",
      comment:
        "Configuration is parsed before anything starts, and every service is built from it. It " +
        "takes the scope a flag is evaluated for from `discovery/` and the default search provider " +
        "from `music/`.",
      from: "config",
      to: everythingExcept("config", "discovery", "music", "types", "util"),
    },
    {
      name: "moderation-only-judges-a-source",
      comment:
        "The adult block decides about a source from its fields alone, so every path to playback " +
        "can apply it. A feature or transport import would tie the decision to one of those paths.",
      from: "moderation",
      to: everythingExcept("moderation", "sources", "types"),
    },
    {
      name: "observability-does-not-act-on-playback",
      comment:
        "Metrics, traces and analytics describe what other layers did. They must not reach the " +
        "commands, streamer, userbots or Discord client that act. `session/` is permitted because " +
        "`session-metrics.ts` reads each live session's snapshot.",
      from: "observability",
      to: everythingExcept(
        "observability",
        "config",
        "music",
        "session",
        "sources",
        "sports",
        "util",
        "web/shared",
      ),
    },
    {
      name: "state-does-not-depend-on-transports",
      comment:
        "`state/` is the resume snapshot written to disk and read back at startup — before any " +
        "transport exists. Depending on one makes recovery contingent on the gateway being up.",
      from: "state",
      to: everythingExcept(
        "state",
        "machine",
        "metadata",
        "sources",
        "types",
        "util",
      ),
    },
    {
      name: "pool-only-leases-streamers",
      comment:
        "The pool gives each userbot account to one voice channel at a time. It must not know " +
        "which session, command or station asked, or what will play.",
      from: "pool",
      to: everythingExcept("pool", "config", "streamer", "types", "util"),
    },
    {
      name: "streamer-does-not-choose-what-plays",
      comment:
        "The streamer sends one resolved source to a voice connection. The machine tells it when " +
        "to start and stop, so it must not reach the session, commands, queue state or catalogs.",
      from: "streamer",
      to: everythingExcept(
        "streamer",
        "config",
        "machine",
        "observability",
        "sources",
        "types",
        "util",
      ),
    },
  ],
  owners: [
    {
      name: "process-entry-point",
      comment:
        "Importing `index.ts` logs in the bots and starts playback, so it is run and never imported.",
      module: "index",
    },
    {
      name: "streamer-comes-from-the-pool",
      comment:
        "An account may be in one voice channel at a time, and the pool enforces that. A streamer " +
        "made anywhere else could move an account that is already playing. Import the interface " +
        "from `streamer-types.ts` instead.",
      module: "streamer/streamer",
      allowedFrom: ["pool"],
    },
  ],
} satisfies ArchitectureDefinition;
