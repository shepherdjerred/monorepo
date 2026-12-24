import path from "node:path";
import { createPosterFetcher } from "@shepherdjerred/streambot/metadata/tmdb.ts";
import { PlexArtwork } from "@shepherdjerred/streambot/metadata/plex.ts";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import {
  scanLibrary,
  type LibraryEntry,
  type LibraryRoot,
} from "@shepherdjerred/streambot/sources/library.ts";
import { resolveSource } from "@shepherdjerred/streambot/sources/resolve.ts";
import { sweepSubtitleTempDir } from "@shepherdjerred/streambot/sources/subtitle-process.ts";
import {
  expandPlaylist,
  expandPlaylistWithMetadata,
  listExtractors,
  searchYoutube,
} from "@shepherdjerred/streambot/sources/ytdlp.ts";
import { UserbotPool } from "@shepherdjerred/streambot/pool/userbot-pool.ts";
import { SessionManager } from "@shepherdjerred/streambot/session/session-manager.ts";
import { CommandBot } from "@shepherdjerred/streambot/discord/commands/command-bot.ts";
import { getErrorMessage } from "@shepherdjerred/streambot/util/errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import {
  startMetricsServer,
  stopMetricsServer,
  featureFlagMetrics,
} from "@shepherdjerred/streambot/observability/metrics.ts";
import { setActiveRoomSource } from "@shepherdjerred/streambot/observability/metrics-http.ts";
import { startGpuCollector } from "@shepherdjerred/streambot/observability/gpu-collector.ts";
import { initializeBugsink } from "@shepherdjerred/streambot/observability/bugsink.ts";
import { assertIncomingAudioSupported } from "@shepherdjerred/discord-video-stream";
import { initializeLocalVoiceModels } from "@shepherdjerred/streambot/voice/local-voice.ts";
import { loadSpokenFeedbackClips } from "@shepherdjerred/voice-assistant/spoken-feedback.ts";
import { VOICE_FEEDBACK_CLIP_FILES } from "@shepherdjerred/streambot/voice/constants.ts";
import {
  initializeTelemetry,
  shutdownTelemetry,
} from "@shepherdjerred/streambot/observability/tracing.ts";
import { VoiceCaptureManager } from "@shepherdjerred/streambot/voice/capture-manager.ts";
import {
  dynamicConfigSeed,
  initializeDynamicConfig,
  shutdownDynamicConfig,
} from "@shepherdjerred/streambot/config/dynamic.ts";
import { MediaHistoryStore } from "@shepherdjerred/streambot/history/media-history.ts";
import { DiscoveryService } from "@shepherdjerred/streambot/discovery/discovery-service.ts";
import { MusicService } from "@shepherdjerred/streambot/music/service.ts";
import { MusicCatalog } from "@shepherdjerred/streambot/music/catalog.ts";
import { MusicBrainzProvider } from "@shepherdjerred/streambot/music/musicbrainz-provider.ts";
import { createMusicSearchProviders } from "@shepherdjerred/streambot/music/search-instrumentation.ts";
import { YouTubeMusicProvider } from "@shepherdjerred/streambot/music/youtube-music.ts";
import { SpotifyMetadata } from "@shepherdjerred/streambot/music/spotify.ts";
import { RadioCurator } from "@shepherdjerred/streambot/station/radio-curator.ts";
import { createTvCurator } from "@shepherdjerred/streambot/station/tv-curator.ts";
import {
  mediaFeatureGate,
  musicSearchProviderName,
  webUiEnabled,
  plexPostersEnabled,
} from "@shepherdjerred/streambot/config/media-features.ts";
import {
  createUsageAnalytics,
  installUsageAnalytics,
  shutdownUsageAnalytics,
  usageAnalyticsTransport,
} from "@shepherdjerred/streambot/observability/product-analytics.ts";
import { AnalyticsIdentityStore } from "@shepherdjerred/streambot/observability/analytics-identity.ts";
import { WebCatalog } from "@shepherdjerred/streambot/web/server/catalog.ts";
import { startWebServer } from "@shepherdjerred/streambot/web/server/start.ts";
import { PinchtabSportsBrowser } from "@shepherdjerred/streambot/sports/pinchtab.ts";
import { SportsService } from "@shepherdjerred/streambot/sports/sports-service.ts";
import { LolEsportsClient } from "@shepherdjerred/streambot/sports/lolesports.ts";
import { LolPlaybackSchedules } from "@shepherdjerred/streambot/sports/playback-schedules.ts";
import { scheduledPlaybackPorts } from "@shepherdjerred/streambot/session/scheduled-playback.ts";
import { startScheduleServer } from "@shepherdjerred/streambot/sports/schedule-server.ts";
import { createSportsResolver } from "@shepherdjerred/streambot/sources/create-sports-resolver.ts";
import { resolveVoiceOpenAiAccess } from "@shepherdjerred/streambot/voice/openai-access.ts";

const LIBRARY_REFRESH_MS = 5 * 60 * 1000;

/**
 * Built before the sessions so the player card shares the web remote's song-art lookup, which the
 * web server binds when it starts.
 */
function createWebCatalog(
  library: () => readonly LibraryEntry[],
  discovery: DiscoveryService,
  options: {
    readonly tmdbApiKey: string | undefined;
    readonly sports: SportsService;
    readonly plexArtwork: PlexArtwork | undefined;
  },
): WebCatalog {
  const { tmdbApiKey, sports, plexArtwork } = options;
  return new WebCatalog(library, discovery, {
    ...(tmdbApiKey === undefined
      ? {}
      : { fetchPoster: createPosterFetcher(tmdbApiKey) }),
    sports,
    ...(plexArtwork === undefined ? {} : { plexArtwork }),
  });
}

function createSportsBrowser(config: ReturnType<typeof loadConfig>) {
  return config.browser.baseUrl === undefined
    ? new PinchtabSportsBrowser({
        baseUrl:
          config.pinchtab.baseUrl ??
          "http://pinchtab.pinchtab.svc.cluster.local:9867",
        token: config.pinchtab.token,
      })
    : new PinchtabSportsBrowser({
        baseUrl: config.browser.baseUrl,
        token: config.browser.token,
        protocol: "first-party",
      });
}

async function main(): Promise<void> {
  // Initialize before anything else so early failures are captured.
  const bugsink = initializeBugsink();
  const config = loadConfig();
  await initializeDynamicConfig({
    seed: dynamicConfigSeed(config),
    config,
    log: logger.warn,
    metrics: featureFlagMetrics,
  });
  // Manual voice spans and correlated logs must be active before model initialization emits its
  // first diagnostics. The OpenAI SDK's own tracing remains explicitly disabled per turn.
  initializeTelemetry(config.observability);
  installUsageAnalytics(
    createUsageAnalytics({
      identities: new AnalyticsIdentityStore(
        path.join(config.state.dir, "streambot-analytics.sqlite"),
      ),
      enabled: () => config.analytics.enabled,
      transport: usageAnalyticsTransport(config.analytics),
    }),
  );
  const voiceCaptureManager = new VoiceCaptureManager(config.voice.capture);
  // Fail loud at boot if the patched node-datachannel prebuild is missing its
  // incoming-SSRC routing — otherwise voice receive would be silently broken.
  if (config.voice.enabled) {
    assertIncomingAudioSupported();
  }
  const voiceModels = await initializeLocalVoiceModels(config.voice);
  // Same posture as the models: pinned assets, loaded and validated at boot, fatal when broken.
  const voiceFeedbackClips =
    voiceModels === null
      ? null
      : await loadSpokenFeedbackClips(
          config.voice.assetsDir,
          VOICE_FEEDBACK_CLIP_FILES,
        );
  logger.info("starting streambot", {
    userTokenCount: config.discord.userTokens.length,
    videosDir: config.library.videosDir,
    mediaDirs: config.library.mediaDirs,
    hardwareAcceleration: config.stream.hardwareAcceleration,
    subtitles: config.subtitles.enabled,
    voiceAssistant: config.voice.enabled,
    voiceRuntime: voiceModels?.runtime,
  });

  startMetricsServer(config.observability.metricsPort);
  // GPU per-pod attribution via /proc/<pid>/fdinfo polling. Resolves the shared-renderD128
  // attribution problem (streambot + Plex on the same node) without needing the broken
  // intel_gpu_top PMU path on Gen 12+ Raptor Lake.
  startGpuCollector();

  // Clear any subtitle temp files orphaned by a previous run (e.g. a resolve that was aborted before
  // the stream cleaned up after itself).
  await sweepSubtitleTempDir();

  const roots: LibraryRoot[] = [
    { dir: config.library.videosDir, label: "videos" },
    ...config.library.mediaDirs.map((dir) => ({
      dir,
      label: path.basename(dir),
    })),
  ];

  let library: LibraryEntry[] = [];
  async function refreshLibrary(): Promise<void> {
    try {
      library = await scanLibrary(roots, config.library.extensions);
      logger.info("library scanned", { count: library.length });
    } catch (error) {
      logger.error("library refresh failed", { error: getErrorMessage(error) });
    }
  }
  await refreshLibrary();
  // Process-local in-memory media library rescan for Discord autocomplete
  // (refreshes the in-process `library` array from mounted NFS directories;
  // not a durable recurring business schedule).
  const refreshTimer = setInterval(() => {
    void refreshLibrary();
  }, LIBRARY_REFRESH_MS);

  const history = new MediaHistoryStore(
    path.join(config.state.dir, "streambot.sqlite"),
  );
  history.prune();
  const musicCatalog = new MusicCatalog();
  const music = new MusicService(
    musicCatalog,
    new SpotifyMetadata(),
    (query, signal, limit) => searchYoutube(config, query, signal, limit),
  );
  const discovery = new DiscoveryService({
    library: () => library,
    history,
    historyEnabled: mediaFeatureGate.history,
    searchYoutube: (query, signal, limit) =>
      searchYoutube(config, query, signal, limit),
  });
  const sportsBrowser = createSportsBrowser(config);
  const lol = new LolEsportsClient();
  const sports = new SportsService(sportsBrowser, lol);
  let schedules: LolPlaybackSchedules | undefined;
  const sportsResolver = createSportsResolver(sportsBrowser, config);
  const plexArtwork =
    config.plex === undefined ? undefined : new PlexArtwork(config.plex);

  // Log every userbot in and snapshot guild membership before anything tries to acquire one.
  const pool = new UserbotPool(config.discord.userTokens, config);
  await pool.start();

  // The command bot resolves sessions lazily so it can be constructed before the SessionManager
  // (which needs the bot's `announce`), breaking the wiring cycle.
  const refs: { sessions: SessionManager | null } = { sessions: null };
  const commandBot = new CommandBot({
    getSchedules: () => schedules,
    userbotIds: () => pool.userIds(),
    music,
    config,
    getSessions: () => {
      if (refs.sessions === null) {
        throw new Error("session manager not initialized");
      }
      return refs.sessions;
    },
    library: () => library,
    expandPlaylist: (url, signal, progress) =>
      expandPlaylist(config, url, signal, progress),
    expandPlaylistWithMetadata: (url, signal) =>
      expandPlaylistWithMetadata(config, url, signal),
    listSources: (signal) => listExtractors(config, signal),
    resolvePlaySource: (source, signal) =>
      resolveSource(config, source, signal, { sportsResolver, lol }),
    discovery,
    sports,
    history,
    featureGate: mediaFeatureGate,
  });
  const webCatalog = createWebCatalog(() => library, discovery, {
    tmdbApiKey: config.tmdb?.apiKey,
    sports,
    plexArtwork,
  });
  const sessions = new SessionManager({
    prepareSportsInput: sportsResolver.prepare.bind(sportsResolver),
    config,
    pool,
    resolveSource: (input, signal) =>
      resolveSource(config, input.source, signal, {
        ...(input.preResolved === undefined
          ? {}
          : { preResolved: input.preResolved }),
        sportsResolver,
        lol,
      }),
    announce: (channelId, message) => commandBot.announce(channelId, message),
    cards: commandBot.cards,
    library: () => library,
    songArtwork: () => webCatalog.artwork.songArtwork,
    resolvePlaySource: (source, signal) =>
      resolveSource(config, source, signal, { sportsResolver, lol }),
    voiceModels,
    voiceFeedbackClips,
    voiceCaptureManager,
    discovery,
    sports,
    history,
    featureGate: mediaFeatureGate,
    voiceRoomHumanIds: (guildId, channelId) =>
      commandBot.voiceRoomHumanIds(guildId, channelId),
    stationCurators: {
      radio: new RadioCurator({
        history,
        historyEnabled: mediaFeatureGate.history,
        music,
        searchYoutube: (query, signal, limit) =>
          searchYoutube(config, query, signal, limit),
        ytDlpPath: config.ytDlpPath,
        openAi: resolveVoiceOpenAiAccess(config.voice),
      }),
      tv: createTvCurator({
        history,
        historyEnabled: mediaFeatureGate.history,
        libraryEntries: () => library,
        plexMetadata: plexArtwork,
        searchYoutube: (query, signal, limit) =>
          searchYoutube(config, query, signal, limit),
        ytDlpPath: config.ytDlpPath,
        openAi: resolveVoiceOpenAiAccess(config.voice),
      }),
    },
  });
  refs.sessions = sessions;
  setActiveRoomSource(() => sessions.activeRoomCount());

  await Promise.all([commandBot.login(), commandBot.ready]);
  // Resume after login so the back-online announcements can be posted (and the pool is up).
  await sessions.resumeAll();
  if (config.scheduling !== undefined) {
    schedules = new LolPlaybackSchedules(
      path.join(config.state.dir, "streambot-schedules.sqlite"),
      lol,
      scheduledPlaybackPorts({
        sessions,
        resolve: (source, signal) =>
          resolveSource(config, source, signal, { sportsResolver, lol }),
        authority: (target) => commandBot.scheduleAuthority(target),
        allowed: async (target) => {
          const scope = {
            guildId: target.guildId,
            channelId: target.channelId,
            userId: target.userId,
          };
          return (
            (await mediaFeatureGate.sportsStreaming?.(scope)) === true &&
            (await mediaFeatureGate.lolEsports?.(scope)) === true &&
            (await mediaFeatureGate.lolAutoplay?.(scope)) === true &&
            (await sessions.numbered.selected(scope)) !== undefined &&
            target.slot <= sessions.numbered.maximum(target.guildId)
          );
        },
      }),
    );
  }
  const scheduleServer =
    schedules === undefined || config.scheduling === undefined
      ? undefined
      : startScheduleServer(config.scheduling, schedules, sports);
  const web =
    config.web === undefined
      ? undefined
      : await startWebServer({
          bootstrap: config.web,
          bugsink,
          stateDir: config.state.dir,
          applicationId: () => commandBot.web.webApplicationId(),
          plexPostersEnabled,
          playback: {
            ...(schedules === undefined ? {} : { schedules }),
            music,
            musicSearch: createMusicSearchProviders(
              {
                "youtube-music": new YouTubeMusicProvider(),
                musicbrainz: new MusicBrainzProvider(musicCatalog),
              },
              musicSearchProviderName,
            ),
            expandPlaylist: (url, signal, progress) =>
              expandPlaylist(config, url, signal, progress),
            expandPlaylistWithMetadata: (url, signal) =>
              expandPlaylistWithMetadata(config, url, signal),
            sessions,
            bot: commandBot.web,
            featureGate: mediaFeatureGate,
            webEnabled: webUiEnabled,
            catalog: webCatalog,
            announce: (channelId, message) =>
              commandBot.announce(channelId, message),
            commands: {
              config,
              library: () => library,
              discovery,
              history,
              sports,
              featureGate: mediaFeatureGate,
              resolvePlaySource: (source, signal) =>
                resolveSource(config, source, signal, { sportsResolver, lol }),
            },
          },
        });
  logger.info("streambot ready");

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info("shutting down");
    clearInterval(refreshTimer);
    await web?.stop();
    await scheduleServer?.stop(true);
    schedules?.close();
    // Flush per-session resume state BEFORE stopping streams — getPosition() goes null once stopped.
    await sessions.destroyAll();
    await commandBot.destroy();
    await pool.destroy();
    await voiceModels?.close();
    await voiceCaptureManager.shutdown();
    history.close();
    music.loads.close();
    await shutdownDynamicConfig();
    await shutdownUsageAnalytics();
    await shutdownTelemetry();
    await stopMetricsServer();
    process.exit(0);
  }
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

await main();
