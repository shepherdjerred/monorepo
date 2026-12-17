import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import type {
  ConcreteResolvedSource,
  ResolvedSource,
} from "@shepherdjerred/streambot/machine/types.ts";
import type { Source } from "@shepherdjerred/streambot/sources/source.ts";
import type { MediaInfo } from "@shepherdjerred/streambot/sources/probe.ts";
import type {
  ProbedAudio,
  ProbedVideo,
  RankedTracks,
} from "@shepherdjerred/streambot/sources/probed-media.ts";
import { probePlaybackSource } from "@shepherdjerred/streambot/sources/source-probe.ts";
import type {
  PrepareSportsInput,
  PreparedSportsInput,
} from "@shepherdjerred/streambot/sports/prepared-input.ts";
import type { SportsResolver } from "@shepherdjerred/streambot/sports/types.ts";
import { sportsEventForSource } from "@shepherdjerred/streambot/sports/sports-resolver.ts";
import { preparedSportsInputFields } from "@shepherdjerred/streambot/sources/prepared-input-fields.ts";

export async function resolveSportsRequest(
  config: Config,
  source: Source,
  signal: AbortSignal,
  options:
    | {
        readonly preResolved?: ResolvedSource;
        readonly sportsResolver?: SportsResolver;
      }
    | undefined,
): Promise<ResolvedSource | undefined> {
  if (
    options?.preResolved !== undefined &&
    "sportsRecipe" in options.preResolved
  )
    return options.preResolved;
  const prepare = options?.sportsResolver?.prepare;
  return prepare === undefined ||
    source.kind !== "url" ||
    source.sportsEvent?.provider === "lolesports" ||
    sportsEventForSource(source.url) === null
    ? undefined
    : await resolvePreparedSportsSource(config, source, signal, prepare);
}
export function assertSportsHasAudioAndVideo(info: MediaInfo | null): void {
  if (
    info === null ||
    info.videoCodec === "unknown" ||
    info.audioCodec === "unknown" ||
    info.width === undefined ||
    info.width <= 0 ||
    info.height === undefined ||
    info.height <= 0 ||
    info.audioChannels === undefined ||
    info.audioChannels <= 0
  ) {
    throw new Error("The sports source did not provide both audio and video");
  }
}

/** Display properties a live rendition was probed with, re-probed on each playback attempt. */
function probedSportsProperties(info: MediaInfo | null): {
  probedVideo?: ProbedVideo;
  probedAudio?: ProbedAudio;
  rankedTracks?: RankedTracks;
} {
  return {
    ...(info?.video === undefined ? {} : { probedVideo: info.video }),
    ...(info?.audio === undefined ? {} : { probedAudio: info.audio }),
    ...(info === null ? {} : { rankedTracks: info.ranked }),
  };
}

function concreteSportsInput(
  prepared: PreparedSportsInput,
): ConcreteResolvedSource {
  return {
    title: prepared.title,
    ...preparedSportsInputFields(prepared),
    mediaKind: "video",
    live: true,
    chapters: [],
  };
}

/** Candidate validation runs inside the adapter's selection loop, including actual playback. */
export async function validatePreparedSportsInput(
  config: Config,
  prepared: PreparedSportsInput,
  signal: AbortSignal,
): Promise<PreparedSportsInput> {
  const info = await probePlaybackSource(
    config,
    concreteSportsInput(prepared),
    signal,
    true,
  );
  signal.throwIfAborted();
  assertSportsHasAudioAndVideo(info);
  return {
    ...prepared,
    validated: true,
    hdr: info?.hdr ?? false,
    ...probedSportsProperties(info),
    ...(info?.videoStreamIndex === undefined
      ? {}
      : { videoStreamIndex: info.videoStreamIndex }),
    ...(info?.audioStreamIndex === undefined
      ? {}
      : { audioStreamIndex: info.audioStreamIndex }),
  };
}

/** The display properties validation already recorded on a prepared input. */
function validatedSportsProperties(prepared: PreparedSportsInput) {
  return {
    hdr: prepared.hdr ?? false,
    ...(prepared.probedVideo === undefined
      ? {}
      : { probedVideo: prepared.probedVideo }),
    ...(prepared.probedAudio === undefined
      ? {}
      : { probedAudio: prepared.probedAudio }),
    ...(prepared.rankedTracks === undefined
      ? {}
      : { rankedTracks: prepared.rankedTracks }),
  };
}

async function probeSportsProperties(
  config: Config,
  concrete: ConcreteResolvedSource,
  signal: AbortSignal,
) {
  const info = await probePlaybackSource(config, concrete, signal, true);
  signal.throwIfAborted();
  assertSportsHasAudioAndVideo(info);
  return { hdr: info?.hdr ?? false, ...probedSportsProperties(info) };
}

export async function resolvePreparedSportsSource(
  config: Config,
  source: Extract<Source, { kind: "url" }>,
  signal: AbortSignal,
  prepare: PrepareSportsInput,
): Promise<ResolvedSource> {
  const prepared = await prepare({ sourceUrl: source.url }, signal);
  try {
    signal.throwIfAborted();
    const concrete = concreteSportsInput(prepared);
    // Candidate validation already probed these exact inputs; probing the same live stream again
    // cost up to another 15s per launch. Only a preparer that skipped validation probes here.
    const finalized = {
      ...concrete,
      ...(prepared.validated === true
        ? validatedSportsProperties(prepared)
        : await probeSportsProperties(config, concrete, signal)),
    };
    const {
      ffmpegInput: _input,
      ffmpegInputHeaders: _headers,
      ffmpegInputOptions: _options,
      audioInput: _audio,
      audioInputHeaders: _audioHeaders,
      audioInputOptions: _audioOptions,
      ...metadata
    } = finalized;
    return {
      ...metadata,
      sportsRecipe: { sourceUrl: source.url },
      playbackSource: source,
      provenance: { provider: "url", canonicalUrl: source.url },
    };
  } finally {
    await prepared.close();
  }
}
