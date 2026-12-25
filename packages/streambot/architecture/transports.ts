import type { ArchitectureDefinition } from "@shepherdjerred/architecture/definition";
import { everythingExcept } from "./layers.ts";

/** The places a person reaches playback from, and the session that joins them. */
export const transports = {
  boundaries: [
    {
      name: "commands-do-not-depend-on-a-session-or-streamer",
      comment:
        "Discord, voice and the web all send a command to this service, and the session passes in " +
        "the playback it acts on. An import of a session, streamer or one of those front ends " +
        "would tie every command to it. `discord/` is permitted for the replies the music and " +
        "queue commands write.",
      from: "commands",
      to: everythingExcept(
        "commands",
        "config",
        "discord",
        "discovery",
        "history",
        "machine",
        "metadata",
        "moderation",
        "music",
        "observability",
        "sources",
        "sports",
        "state",
        "types",
        "util",
      ),
    },
    {
      name: "discord-does-not-own-voice-connections",
      comment:
        "Slash commands and player cards ask a session to act. The session leases a userbot and " +
        "drives its streamer, so reaching either from here would bypass the lease. The web remote " +
        "is a separate front end.",
      from: "discord",
      to: everythingExcept(
        "discord",
        "commands",
        "config",
        "discovery",
        "history",
        "machine",
        "metadata",
        "moderation",
        "music",
        "observability",
        "session",
        "sources",
        "sports",
        "state",
        "station",
        "types",
        "util",
        "voice",
      ),
    },
    {
      name: "session-does-not-depend-on-the-web",
      comment:
        "A session joins the machine, streamer, Discord cards, stations and voice of one room. The " +
        "web remote is optional and reads sessions, so a room must run without it.",
      from: "session",
      to: everythingExcept(
        "session",
        "commands",
        "config",
        "discord",
        "discovery",
        "history",
        "machine",
        "metadata",
        "music",
        "observability",
        "pool",
        "sources",
        "sports",
        "state",
        "station",
        "streamer",
        "types",
        "util",
        "voice",
      ),
    },
    {
      name: "station-only-feeds-a-session",
      comment:
        "A station picks the next item and queues it through its session. It must not send to a " +
        "voice connection, lease an account or write Discord messages. `voice/` is permitted for " +
        "the OpenAI access and model name that the curators share with the assistant.",
      from: "station",
      to: everythingExcept(
        "station",
        "commands",
        "config",
        "discovery",
        "history",
        "machine",
        "metadata",
        "moderation",
        "music",
        "session",
        "sources",
        "sports",
        "state",
        "types",
        "util",
        "voice",
      ),
    },
    {
      name: "voice-acts-through-commands",
      comment:
        "The assistant turns speech into a command, so a spoken request gets the same checks as a " +
        "typed one. It must not reach a session, the machine, the queue's sources or Discord.",
      from: "voice",
      to: everythingExcept(
        "voice",
        "commands",
        "config",
        "observability",
        "sports",
        "state",
        "streamer",
        "types",
        "util",
      ),
    },
    {
      name: "web-client-does-not-depend-on-server",
      comment:
        "The browser uses sanitized contracts; server credentials and media paths cannot enter its bundle.",
      from: "web/client",
      to: everythingExcept(
        "web/client",
        "web/shared",
        "history",
        "music",
        "sports",
      ),
    },
    {
      name: "web-server-does-not-own-voice-connections",
      comment:
        "The API authenticates a request and passes it to a command or session. It must not lease a " +
        "userbot, drive a streamer or talk to the assistant, and it serves the client as built " +
        "files.",
      from: "web/server",
      to: everythingExcept(
        "web/server",
        "web/shared",
        "commands",
        "config",
        "discord",
        "discovery",
        "history",
        "machine",
        "metadata",
        "music",
        "observability",
        "session",
        "sources",
        "sports",
        "state",
        "station",
        "types",
        "util",
      ),
    },
    {
      name: "web-shared-only-declares-contracts",
      comment:
        "Both the browser and the server load these schemas, so anything imported here enters the " +
        "browser bundle.",
      from: "web/shared",
      to: everythingExcept(
        "web/shared",
        "history",
        "metadata",
        "music",
        "sports",
      ),
    },
  ],
} satisfies ArchitectureDefinition;
