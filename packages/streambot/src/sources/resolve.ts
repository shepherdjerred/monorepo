import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import { z } from "zod";
import {
  sourceLabel,
  type Source,
} from "@shepherdjerred/streambot/sources/source.ts";
import {
  type ConcreteResolvedSource,
  type ResolvedSource,
} from "@shepherdjerred/streambot/machine/types.ts";
import { probeFileChapters } from "@shepherdjerred/streambot/sources/chapters.ts";
import { resolveWithYtdlp } from "@shepherdjerred/streambot/sources/ytdlp.ts";
import {
  classifyMediaKind,
  reconcileMediaKind,
  type MediaMode,
} from "@shepherdjerred/streambot/sources/media-kind.ts";
import { resolveSubtitleForFile } from "@shepherdjerred/streambot/sources/subtitle-io.ts";
import {
  BlockedSourceError,
  isBlockedSource,
} from "@shepherdjerred/streambot/moderation/adult-block.ts";
import type { MediaInfo } from "@shepherdjerred/streambot/sources/probe.ts";
import {
  probeAndRecordSourceMetadata,
  probePlaybackSource,
} from "@shepherdjerred/streambot/sources/source-probe.ts";
import {
  assertSportsHasAudioAndVideo,
  resolveSportsRequest,
} from "@shepherdjerred/streambot/sources/sports-preparation.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import type {
  SportsEvent,
  SportsResolver,
} from "@shepherdjerred/streambot/sports/types.ts";
import { sportsEventForSource } from "@shepherdjerred/streambot/sports/sports-resolver.ts";
import {
  lolBroadcasts,
  type LolEsportsClient,
} from "@shepherdjerred/streambot/sports/lolesports.ts";
import { PlaybackCommandBoundaryError } from "@shepherdjerred/streambot/commands/playback-command-errors.ts";
import { searchYoutube } from "./ytdlp.ts";
import {
  rankMusicMatches,
  MusicMatchError,
} from "@shepherdjerred/streambot/music/matching.ts";

const log = logger.child("resolve");
const FatalResolutionErrorSchema = z.union([
  z.object({ code: z.literal("ENOENT") }),
  z.object({ cause: z.instanceof(z.ZodError) }),
]);

export type ResolveSourceOptions = {
  readonly preResolved?: ResolvedSource;
  readonly sportsResolver?: SportsResolver;
  readonly lol?: LolEsportsClient;
};

type InitialResolution = {
  readonly resolved: ConcreteResolvedSource;
  readonly probed?: MediaInfo | null;
};

async function resolveLocalSource(
  config: Config,
  source: Extract<Source, { kind: "file" }>,
  signal: AbortSignal,
): Promise<InitialResolution> {
  const subtitle = await resolveSubtitleForFile(
    config,
    source.path,
    source.subtitles,
    signal,
  );
  const probed = await probeAndRecordSourceMetadata(
    config,
    { input: source.path, title: source.title },
    signal,
  );
  const fileDecision = classifyMediaKind(
    {
      mode: source.mode,
      hasVideoStream:
        probed === null ? undefined : probed.videoCodec !== "unknown",
      provider: "local",
      ...(source.spoken === true ? { spoken: true } : {}),
    },
    "video",
  );
  return {
    probed,
    resolved: {
      title: source.title,
      ffmpegInput: source.path,
      mediaKind: fileDecision.kind,
      decidedBy: fileDecision.decidedBy,
      ...(source.spoken === true ? { spoken: true } : {}),
      chapters: await probeFileChapters(config, source.path, signal),
      provenance: { provider: "local" },
      ...(subtitle === undefined ? {} : { subtitle }),
    },
  };
}

async function resolveSportsPage(
  source: Extract<Source, { kind: "url" }>,
  signal: AbortSignal,
  resolver: SportsResolver | undefined,
): Promise<ConcreteResolvedSource> {
  if (resolver === undefined) {
    throw new Error("Sports browser resolver is not configured");
  }
  const stream = await resolver.resolve(source.url, signal);
  return {
    title: stream.title,
    ffmpegInput: stream.input,
    ffmpegInputHeaders: stream.headers,
    ...(stream.inputOptions === undefined
      ? {}
      : { ffmpegInputOptions: stream.inputOptions }),
    mediaKind: "video",
    // The resolver only returns a provider's live player playlist.
    live: true,
    chapters: [],
    provenance: { provider: "url", canonicalUrl: source.url },
  };
}

/**
 * Probe the input ffmpeg will actually open and publish its media properties as a log line + the
 * `streambot_source_info` metric. Takes the input rather than a {@link ResolvedSource} because the
 * local-file branch below needs the probe result *before* it can construct one (`mediaKind` is
 * required, and the classifier's strongest rule is "has no video stream"). Returns the probe result
 * so the caller can thread fields the pipeline needs (HDR). Best-effort — {@link probeMedia} never
 * throws, and a null result (probe failed) simply skips the update.
 */

/**
 * Re-type an item as music after the final probe found no picture in it.
 *
 * The second input has to go with it. It only ever exists because a video pass asked for a `+`
 * merge, and the music pipeline runs one input with `-vn`; leaving it set would have
 * `prepareStream` emit `-map 1:a:0` against an input the audio path never opens.
 */
function demoteToMusic(
  resolved: ConcreteResolvedSource,
): ConcreteResolvedSource {
  const {
    audioInput: _audioInput,
    audioInputHeaders: _audioInputHeaders,
    ...withoutSecondInput
  } = resolved;
  return {
    ...withoutSecondInput,
    mediaKind: "music",
    decidedBy: "no-video-stream",
  };
}

/**
 * A request explicitly asked for video and the input has no picture.
 *
 * Thrown rather than quietly demoted because `"video"` is only ever explicit here: a user typed
 * `mode:video`, or `streambot-music-over-voice-enabled` is off and the rollout gate forced the
 * pre-split transport. Silently playing it as music would ignore both — and in the rollout case
 * would make the flag a switch that does not switch anything off. An inferred video guess is a
 * different thing and is still demoted on the probe's evidence.
 */
export class UnsupportedVideoRequestError extends Error {
  constructor(title: string) {
    super(
      `"${title}" has no video track, so it cannot play as a video stream. Requeue it without \`mode:video\`, or ask an admin to enable music playback for this server.`,
    );
    this.name = "UnsupportedVideoRequestError";
  }
}

/**
 * Fold the final ffprobe result into a resolved source: apply rule 1's last word (see
 * {@link reconcileMediaKind}), then thread the probed HDR flag and duration.
 *
 * Exported and pure specifically so it is reachable by a unit test. `resolveSource` around it is
 * subprocess I/O — yt-dlp and ffprobe, imported directly — which no test in this package can drive,
 * and this is the assembly that decides which transport an item actually plays on. Keeping it out
 * here shrinks the untestable surface to the single call below.
 */
export function finalizeResolved(
  resolved: ConcreteResolvedSource,
  info: MediaInfo | null,
  requestedMode: MediaMode | undefined,
): ConcreteResolvedSource {
  const reconciled = reconcileMediaKind(
    resolved.mediaKind,
    // ffprobe reports `"unknown"` only when it found no video stream at all. A FAILED probe is
    // `null` and reports nothing, so it changes nothing.
    info === null ? undefined : info.videoCodec !== "unknown",
    requestedMode,
  );
  if (reconciled?.outcome === "unsupported") {
    throw new UnsupportedVideoRequestError(resolved.title);
  }
  return {
    ...(reconciled === undefined ? resolved : demoteToMusic(resolved)),
    ...(info?.hdr === true ? { hdr: true } : {}),
    ...probedProperties(info),
    ...(info?.durationSeconds === undefined
      ? {}
      : { durationSeconds: info.durationSeconds }),
  };
}

/**
 * The probed display properties, plus the probed video stream index. The index matters for every
 * source, not only sports: without it the fork maps `0:v`, which also matches embedded cover art
 * and MKV image attachments, so a poster frame would get its own encode branch.
 */
function probedProperties(
  info: MediaInfo | null,
): Partial<
  Pick<
    ConcreteResolvedSource,
    "probedVideo" | "probedAudio" | "ffmpegVideoStreamIndex" | "rankedTracks"
  >
> {
  if (info === null) return {};
  return {
    ...(info.video === undefined ? {} : { probedVideo: info.video }),
    ...(info.audio === undefined ? {} : { probedAudio: info.audio }),
    rankedTracks: info.ranked,
    ...(info.video === undefined || info.videoStreamIndex === undefined
      ? {}
      : { ffmpegVideoStreamIndex: info.videoStreamIndex }),
  };
}

function withSportsRenditions(
  resolved: ConcreteResolvedSource,
  info: MediaInfo,
): ConcreteResolvedSource {
  return {
    ...resolved,
    ...(info.videoStreamIndex === undefined
      ? {}
      : { ffmpegVideoStreamIndex: info.videoStreamIndex }),
    ...(info.audioStreamIndex === undefined
      ? {}
      : { ffmpegAudioStreamIndex: info.audioStreamIndex }),
  };
}

/**
 * Resolve a {@link Source} to a {@link ResolvedSource} ffmpeg can read: local files pass straight
 * through, URL/search sources go through the system yt-dlp. Adult sources are rejected here — once
 * up front on the obvious request, and again on the yt-dlp-resolved domain (inside
 * {@link resolveWithYtdlp}) for searches/redirects. This is the machine's `resolveSource` actor.
 *
 * When `preResolved` is given (from `/stream play`'s synchronous pre-validation), the expensive
 * yt-dlp/subtitle work is skipped and that result is used directly — only the cheap local probe
 * still runs, so observability (source-info metric/log) stays consistent either way.
 */
async function resolveLolSource(
  config: Config,
  event: SportsEvent,
  signal: AbortSignal,
  client: LolEsportsClient | undefined,
): Promise<InitialResolution> {
  if (client === undefined)
    throw new Error("LoL Esports resolver is not configured");
  const match = await client.findMatch(event, signal);
  if (match?.state !== "inProgress")
    throw new PlaybackCommandBoundaryError(
      "This LoL series is not live. Refresh its schedule.",
    );
  for (const url of lolBroadcasts(match)) {
    signal.throwIfAborted();
    try {
      const candidate = await resolveWithYtdlp(
        config,
        { kind: "url", url, mode: "video" },
        signal,
        true,
      );
      const probed = await probePlaybackSource(
        config,
        { ...candidate, title: event.title },
        signal,
        true,
      );
      assertSportsHasAudioAndVideo(probed);
      const thumbnailUrl =
        event.artwork?.thumbnailUrl ?? event.artwork?.league?.logoUrl;
      return {
        probed,
        resolved: {
          ...candidate,
          title: event.title,
          // Only a live broadcast gets this far (`requireLive` above).
          live: true,
          ...(new URL(url).hostname === "www.twitch.tv"
            ? { discontinuousLive: true }
            : {}),
          provenance: {
            provider: "url",
            canonicalUrl: event.pageUrl,
            ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
          },
        },
      };
    } catch (error) {
      signal.throwIfAborted();
      if (FatalResolutionErrorSchema.safeParse(error).success) throw error;
    }
  }
  throw new PlaybackCommandBoundaryError(
    "No official English broadcast with live audio and video could be started.",
  );
}

function lolEventForSource(source: Source): SportsEvent | undefined {
  if (source.kind !== "url") return undefined;
  return source.sportsEvent?.provider === "lolesports"
    ? source.sportsEvent
    : undefined;
}

async function resolveInitialSource(
  config: Config,
  source: Source,
  signal: AbortSignal,
  options: ResolveSourceOptions | undefined,
): Promise<InitialResolution> {
  let resolved: ConcreteResolvedSource;
  const lolEvent = lolEventForSource(source);
  // `undefined` means "not probed yet"; `null` means "probed and it failed". Conflating the two
  // would re-probe a local file whose probe legitimately returned nothing.
  let probed: MediaInfo | null | undefined;
  if (options?.preResolved !== undefined) {
    if ("sportsRecipe" in options.preResolved)
      throw new Error("Deferred sports input was not handled");
    resolved = options.preResolved;
  } else if (lolEvent !== undefined) {
    const initial = await resolveLolSource(
      config,
      lolEvent,
      signal,
      options?.lol,
    );
    resolved = initial.resolved;
    probed = initial.probed;
  } else if (
    source.kind === "url" &&
    sportsEventForSource(source.url) !== null
  ) {
    resolved = await resolveSportsPage(source, signal, options?.sportsResolver);
  } else if (source.kind === "file") {
    const local = await resolveLocalSource(config, source, signal);
    resolved = local.resolved;
    probed = local.probed;
    // A local file's ffmpeg input is final before anything else resolves, so the probe that feeds
    // the source-info metric can run here — and it has to, because `mediaKind` is required at
    // construction and "the file has no video stream" is the rule that decides it.
  } else {
    resolved = await resolveWithYtdlp(config, source, signal);
  }
  return { resolved, ...(probed === undefined ? {} : { probed }) };
}

export async function resolveSource(
  config: Config,
  source: Source,
  signal: AbortSignal,
  options?: ResolveSourceOptions,
): Promise<ResolvedSource> {
  source = await resolveMusicSourceIfNeeded(config, source, signal, options);
  if (isBlockedSource(source)) {
    throw new BlockedSourceError(sourceLabel(source));
  }
  const sports = await resolveSportsRequest(config, source, signal, options);
  if (sports !== undefined) return sports;
  const initial = await resolveInitialSource(config, source, signal, options);
  let resolved = initial.resolved;
  const probed = initial.probed;
  resolved = withMusicMetadata(source, resolved);
  // For yt-dlp and pre-resolved sources the ffmpeg input only becomes final once a format has been
  // chosen, so the probe runs here — on the URL the streamer will open, not on some earlier
  // candidate. Sports also probe a split audio companion: ffmpeg maps that separate input,
  // so both its audio and the primary input's video must be usable.
  const sportsSource =
    source.kind === "url" && sportsEventForSource(source.url) !== null;
  const info =
    probed === undefined
      ? await probePlaybackSource(config, resolved, signal, sportsSource)
      : probed;
  if (sportsSource) assertSportsHasAudioAndVideo(info);
  // Rule 1's authoritative moment, plus the probed HDR flag and duration. The yt-dlp audio-first
  // pass is deliberately blind to "the selected stream has no picture" (it is true of every item
  // there), so an explicit `mode: "video"` on an audio-only source survives classification and the
  // video selector's `/bestaudio` tail lands on an audio format. This probe of the chosen input is
  // the last place that can be caught before the fork's `attachPipeline` hard-throws "No video
  // stream in media" with ffmpeg already spawned and Go Live already open.
  const finalized = finalizeResolved(resolved, info, source.mode);
  if (sportsSource && finalized.mediaKind !== "video") {
    throw new Error("The sports source could not be confirmed as video");
  }
  if (finalized.mediaKind !== resolved.mediaKind) {
    log.warn("media kind downgraded after probing the chosen input", {
      title: resolved.title,
      from: resolved.mediaKind,
      to: finalized.mediaKind,
      decidedBy: "no-video-stream",
    });
  }
  return sportsSource && info !== null
    ? withSportsRenditions(finalized, info)
    : finalized;
}

async function resolveMusicSourceIfNeeded(
  config: Config,
  source: Source,
  signal: AbortSignal,
  options?: ResolveSourceOptions,
): Promise<Source> {
  return options?.preResolved === undefined
    ? await resolveMusicSource(config, source, signal)
    : source;
}

async function resolveMusicSource(
  config: Config,
  source: Source,
  signal: AbortSignal,
): Promise<Source> {
  if (source.music !== undefined && source.kind === "search") {
    const results = rankMusicMatches(
      source.music,
      await searchYoutube(config, source.query, signal, 10),
    );
    const match = results.find((item) => item.confident);
    if (match === undefined) throw new MusicMatchError(results);
    source = {
      kind: "url",
      url: match.url,
      music: source.music,
      ...(source.mode === undefined ? {} : { mode: source.mode }),
      ...(source.spoken === undefined ? {} : { spoken: source.spoken }),
    };
  }
  return source;
}

function withMusicMetadata(
  source: Source,
  resolved: ConcreteResolvedSource,
): ConcreteResolvedSource {
  return source.music === undefined
    ? resolved
    : { ...resolved, title: sourceLabel(source), playbackSource: source };
}
