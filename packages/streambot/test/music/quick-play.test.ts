import { afterEach, expect, test, vi } from "vitest";
import {
  ApplicationFlags,
  Client,
  GatewayIntentBits,
  IntentsBitField,
} from "discord.js";
import {
  quickPlay,
  prefixPlayQuery,
} from "@shepherdjerred/streambot/discord/quick-play.ts";
import { messageContentAllowed } from "@shepherdjerred/streambot/discord/command-intents.ts";
import type { MusicLinkReply } from "@shepherdjerred/streambot/discord/music-link-reply.ts";
import type { MusicInteraction } from "@shepherdjerred/streambot/discord/music-context.ts";
import type { CommandBotDeps } from "@shepherdjerred/streambot/discord/commands/command-bot-deps.ts";
import { commandJson } from "@shepherdjerred/streambot/discord/commands/commands.ts";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import {
  harness,
  guildId,
  userId,
  voiceChannelId,
  otherChannel,
  statusChannelId,
  number,
} from "#numbered-fixture";
import { fixtureMusic } from "#music-fixture";
import { SONG } from "#music-fixture";
import { musicCommandContext } from "@shepherdjerred/streambot/discord/music-context.ts";
import { queueBatch } from "@shepherdjerred/streambot/commands/queue-batch.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import { playRequestsTotal } from "@shepherdjerred/streambot/observability/web-metrics.ts";
import { loadMusicLink } from "@shepherdjerred/streambot/discord/music-links.ts";

async function playRequests(surface: string, outcome: string) {
  const metric = await playRequestsTotal.get();
  return metric.values
    .filter(
      (value) =>
        value.labels.surface === surface && value.labels.outcome === outcome,
    )
    .reduce((total, value) => total + value.value, 0);
}

const services: ReturnType<typeof fixtureMusic>[] = [];
const pendingPlaylistLoad = Promise.withResolvers<{
  count: number;
  complete: null;
  message: string;
}>().promise;

function savedSportsSource(): Source {
  return {
    kind: "url",
    url: "https://example.com/live",
    sportsEvent: {
      id: "streameast:123",
      provider: "streameast",
      title: "Live game",
      status: "live",
      startsAt: null,
      pageUrl: "https://example.com/live",
    },
  };
}

function gatedQueueDeps(
  context: Awaited<ReturnType<typeof musicCommandContext>>,
  options: { sportsStreaming: boolean; lolEsports?: boolean },
) {
  const routePlayback = vi.fn();
  const lolEsports = options.lolEsports;
  return {
    routePlayback,
    deps: {
      ...context,
      featureGate: {
        assistantV2: () => Promise.resolve(false),
        history: () => Promise.resolve(false),
        musicOverVoice: () => Promise.resolve(true),
        sportsStreaming: () => Promise.resolve(options.sportsStreaming),
        ...(lolEsports === undefined
          ? {}
          : {
              lolEsports: () => Promise.resolve(lolEsports),
            }),
      },
      routePlayback,
    },
  };
}

afterEach(() => {
  playRequestsTotal.reset();
  for (const music of services.splice(0)) music.loads.close();
});
async function setup(
  resolvePlaySource: CommandBotDeps["resolvePlaySource"] = () =>
    Promise.resolve({
      title: "Chosen song",
      mediaKind: "music",
      ffmpegInput: "fixture",
      chapters: [],
    }),
) {
  const featureGate = {
    numberedChannels: () => Promise.resolve(true),
    automaticChannelRouting: () => Promise.resolve(true),
    assistantV2: () => Promise.resolve(false),
    history: () => Promise.resolve(false),
    musicOverVoice: () => Promise.resolve(true),
    spotifyLinks: () => Promise.resolve(true),
  };
  const h = await harness(2, {
    featureGate,
    library: () => [],
    resolvePlaySource,
  });
  const music = fixtureMusic();
  services.push(music);
  const voice: { channelId: string | null } = { channelId: voiceChannelId };
  const issuer: MusicInteraction = {
    guildId,
    channelId: statusChannelId,
    user: { id: userId },
    guild: {
      voiceStates: { cache: new Map<string, typeof voice>([[userId, voice]]) },
    },
  };
  const reply = {
    start: vi.fn(() => Promise.resolve()),
    edit: vi.fn(() => Promise.resolve()),
    onCancel: vi.fn(() => Promise.resolve()),
  } satisfies MusicLinkReply;
  const deps: CommandBotDeps = {
    config: loadConfig({
      BOT_TOKEN: "bot",
      USER_TOKENS: "user",
      VIDEOS_DIR: "/videos",
    }),
    getSessions: () => h.manager,
    library: () => [],
    listSources: () => Promise.resolve([]),
    resolvePlaySource,
    expandPlaylist: () =>
      Promise.resolve(
        Array.from({ length: 250 }, (_, i) => ({
          title: "Song " + String(i),
          url: "https://www.youtube.com/watch?v=h5EofwRzit0",
        })),
      ),
    music,
    featureGate,
  };
  return { ...h, music, deps, issuer, reply, voice };
}

test("/play registers one required query without subcommands", () => {
  const play = commandJson.find((command) => command.name === "play");
  expect(play?.options).toEqual([
    {
      type: 3,
      name: "query",
      description: "Song, artist, title, or link",
      required: true,
    },
  ]);
});
test.each([
  ["!play Daft Punk Get Lucky", "Daft Punk Get Lucky"],
  ["!PLAY\n Get Lucky ", "Get Lucky"],
  ["!play", ""],
  ["!playlist song", null],
  ["hello !play song", null],
  [" !play song", null],
])("prefix parser handles %s", (input, expected) => {
  expect(prefixPlayQuery(input)).toBe(expected);
});

test("missing intent leaves slash commands usable; granted intents can be added before login", async () => {
  expect(messageContentAllowed({ flags: 0 })).toBe(false);
  expect(
    messageContentAllowed({ flags: ApplicationFlags.GatewayMessageContent }),
  ).toBe(true);
  expect(
    messageContentAllowed({
      flags: ApplicationFlags.GatewayMessageContentLimited,
    }),
  ).toBe(true);
  expect(
    messageContentAllowed({
      flags: 0,
      flags_new: String(ApplicationFlags.GatewayMessageContentLimited),
    }),
  ).toBe(true);
  expect(() => messageContentAllowed({})).toThrow();
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const intents = new IntentsBitField(client.options.intents);
  intents.add(GatewayIntentBits.MessageContent);
  client.options.intents = intents;
  expect(client.options.intents.has(GatewayIntentBits.MessageContent)).toBe(
    true,
  );
  await client.destroy();
});

test("quick search uses the real guarded session routing and creates an audio slot", async () => {
  const f = await setup();
  await quickPlay(f.issuer, f.deps, "Get Lucky by Daft Punk", f.reply);
  await vi.waitFor(() =>
    expect(
      f.manager.getExisting(guildId, voiceChannelId, number(1))?.view().current
        ?.source,
    ).toBeDefined(),
  );
  expect(f.reply.edit).toHaveBeenCalledWith(
    expect.objectContaining({ content: expect.stringContaining("Queued") }),
  );
  expect(f.entries.filter((entry) => entry.busy)).toHaveLength(1);
});

test("a pasted Spotify link queues catalog metadata through the shared cancellable loader", async () => {
  const f = await setup();
  await quickPlay(
    f.issuer,
    f.deps,
    "<https://open.spotify.com/track/5nTtCOCds6I0PHMNtqelas>",
    f.reply,
  );
  await vi.waitFor(() =>
    expect(f.reply.edit).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining("Queued") }),
    ),
  );
  await vi.waitFor(() =>
    expect(
      f.manager.getExisting(guildId, voiceChannelId, number(1))?.view().current
        ?.source?.music?.title,
    ).toBe("Get Lucky"),
  );
  const current = f.manager
    .getExisting(guildId, voiceChannelId, number(1))
    ?.view().current;
  expect(current?.source?.music?.title).toBe("Get Lucky");
  expect(current?.source?.music?.artworkId).toBeDefined();
  expect(f.reply.onCancel).toHaveBeenCalledOnce();
});

test("a rejected playlist load replaces its loading reply with the error", async () => {
  const f = await setup();
  const context = {
    userId,
    guildId,
    channelId: statusChannelId,
    slot: number(2),
  };
  f.music.loads.start(context, () => pendingPlaylistLoad);
  f.music.loads.start(context, () => pendingPlaylistLoad);

  await quickPlay(
    f.issuer,
    f.deps,
    "https://www.youtube.com/playlist?list=PLfixture",
    f.reply,
  );

  expect(f.reply.start).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.stringContaining("Loading playlist"),
    }),
  );
  expect(f.reply.edit).toHaveBeenCalledWith(
    expect.objectContaining({
      content: "A playlist is already loading. Finish or cancel it first.",
      components: [],
    }),
  );
});

test("saved catalog tracks route to the audio slot when their request mode was stripped", async () => {
  const f = await setup();
  const context = await musicCommandContext(f.issuer, f.deps);
  const routed: Source[] = [];
  const events: Parameters<typeof context.dispatch>[0][] = [];
  const target = {
    ...context,
    playbackChannel: number(1),
    dispatch: (event: Parameters<typeof context.dispatch>[0]) => {
      events.push(event);
    },
  };
  const deps = {
    ...context,
    routePlayback: async (source: Source) => {
      routed.push(source);
      return target;
    },
  };

  await queueBatch({
    deps,
    sources: [
      {
        kind: "search",
        query: "Daft Punk Get Lucky",
        music: SONG,
      },
    ],
    userId,
    placement: "queue",
    signal: new AbortController().signal,
    surface: "slash",
  });

  expect(routed[0]?.mode).toBe("music");
  expect(events[0]).toMatchObject({
    type: "ADD_BATCH",
    items: [{ source: { music: SONG, mode: undefined } }],
  });
  expect(await playRequests("slash", "ok")).toBe(1);
});

test("saved local audio files route to the audio slot", async () => {
  const f = await setup();
  const context = await musicCommandContext(f.issuer, f.deps);
  const routed: Source[] = [];
  const target = {
    ...context,
    playbackChannel: number(1),
    dispatch: vi.fn(),
  };
  const deps = {
    ...context,
    routePlayback: async (source: Source) => {
      routed.push(source);
      return target;
    },
  };

  await queueBatch({
    deps,
    sources: [
      { kind: "file", path: "/data/music/Anthem.flac", title: "Anthem" },
    ],
    userId,
    placement: "queue",
    signal: new AbortController().signal,
    surface: "slash",
  });
  expect(routed[0]?.mode).toBe("music");
});

test("YouTube playlists reject subtitle requests on the audio slot", async () => {
  const f = await setup();
  await f.manager.numbered.select(
    { guildId, channelId: voiceChannelId, userId },
    number(1),
  );

  await expect(
    loadMusicLink(
      f.issuer,
      f.deps,
      {
        query: "https://www.youtube.com/playlist?list=PLfixture",
        placement: "queue",
        mode: null,
        surface: "slash",
        subtitles: { enabled: true },
      },
      f.reply,
    ),
  ).rejects.toThrow("Channel 1 plays audio only");
  expect(f.reply.start).not.toHaveBeenCalled();
});

test("saved LoL playlist sources respect the feature gate", async () => {
  const f = await setup();
  const context = await musicCommandContext(f.issuer, f.deps);
  const { deps, routePlayback } = gatedQueueDeps(context, {
    sportsStreaming: true,
    lolEsports: false,
  });

  await expect(
    queueBatch({
      deps,
      sources: [
        {
          kind: "url",
          url: "https://lolesports.com/",
          sportsEvent: {
            id: "lolesports:123",
            provider: "lolesports",
            title: "LCK",
            status: "live",
            startsAt: null,
            pageUrl: "https://lolesports.com/",
          },
        },
      ],
      userId,
      placement: "queue",
      signal: new AbortController().signal,
      surface: "slash",
    }),
  ).rejects.toThrow("LoL Esports is not enabled here.");
  expect(routePlayback).not.toHaveBeenCalled();
  expect(await playRequests("slash", "denied")).toBe(1);
});

test("saved sports playlist sources respect the sports feature gate", async () => {
  const f = await setup();
  const context = await musicCommandContext(f.issuer, f.deps);
  const { deps, routePlayback } = gatedQueueDeps(context, {
    sportsStreaming: false,
  });

  await expect(
    queueBatch({
      deps,
      sources: [savedSportsSource()],
      userId,
      placement: "queue",
      signal: new AbortController().signal,
      surface: "slash",
    }),
  ).rejects.toThrow("Sports streams are not enabled here.");
  expect(routePlayback).not.toHaveBeenCalled();
});

test("saved sports playlists reject the audio slot", async () => {
  const f = await setup();
  const context = await musicCommandContext(f.issuer, f.deps);
  const { deps: gatedDeps } = gatedQueueDeps(context, {
    sportsStreaming: true,
  });
  const events: Parameters<typeof context.dispatch>[0][] = [];
  const target = {
    ...context,
    playbackChannel: number(1),
    dispatch: (event: Parameters<typeof context.dispatch>[0]) => {
      events.push(event);
    },
  };

  await expect(
    queueBatch({
      deps: {
        ...gatedDeps,
        routePlayback: async () => target,
      },
      sources: [savedSportsSource()],
      userId,
      placement: "queue",
      signal: new AbortController().signal,
      surface: "slash",
    }),
  ).rejects.toThrow("Sports need a video channel.");
  expect(events).toHaveLength(0);
});

test("quick YouTube playlist loading retains all 250 tracks and the video destination", async () => {
  const f = await setup();
  await quickPlay(
    f.issuer,
    f.deps,
    "https://www.youtube.com/playlist?list=PLfixture",
    f.reply,
  );
  await vi.waitFor(() =>
    expect(f.reply.edit).toHaveBeenCalledWith(
      expect.objectContaining({ content: "Queued 250 track(s)." }),
    ),
  );
  const view = f.manager
    .getExisting(guildId, voiceChannelId, number(2))
    ?.view();
  expect((view?.queue.length ?? 0) + Number(view?.current != null)).toBe(250);
});

test("quick play refuses empty requests and missing voice membership without allocating", async () => {
  const f = await setup();
  await quickPlay(f.issuer, f.deps, " ", f.reply);
  expect(f.reply.start).toHaveBeenCalledWith(
    expect.objectContaining({ content: expect.stringContaining("Try") }),
  );
  f.reply.start.mockClear();
  f.voice.channelId = null;
  await expect(
    quickPlay(f.issuer, f.deps, "Get Lucky", f.reply),
  ).rejects.toThrow("Join a voice channel");
  expect(f.reply.start).not.toHaveBeenCalled();
  expect(f.entries.every((entry) => !entry.busy)).toBe(true);
});

test("moving voice channels during resolution prevents a late quick-play dispatch", async () => {
  const pending =
    Promise.withResolvers<
      Awaited<ReturnType<CommandBotDeps["resolvePlaySource"]>>
    >();
  const resolve = vi.fn(() => pending.promise);
  const f = await setup(resolve);
  const request = quickPlay(
    f.issuer,
    { ...f.deps, resolvePlaySource: resolve },
    "Get Lucky",
    f.reply,
  );
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());
  f.voice.channelId = otherChannel;
  pending.resolve({
    title: "Get Lucky",
    mediaKind: "music",
    ffmpegInput: "fixture",
    chapters: [],
  });
  await expect(request).rejects.toThrow("voice channel changed");
  expect(f.entries.every((entry) => !entry.busy)).toBe(true);
});
