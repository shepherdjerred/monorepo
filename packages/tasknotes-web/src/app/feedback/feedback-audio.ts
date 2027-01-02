import type { SyncCommand } from "@shepherdjerred/facet-protocol";
import completeSoundUrl from "@shepherdjerred/facet-protocol/presentation/audio/complete.wav?url";
import createSoundUrl from "@shepherdjerred/facet-protocol/presentation/audio/create.wav?url";
import deleteSoundUrl from "@shepherdjerred/facet-protocol/presentation/audio/delete.wav?url";
import reverseSoundUrl from "@shepherdjerred/facet-protocol/presentation/audio/reverse.wav?url";
import { z } from "zod";

export type FeedbackCue = "complete" | "create" | "delete" | "reverse";

export const FEEDBACK_CUES: readonly FeedbackCue[] = [
  "complete",
  "create",
  "delete",
  "reverse",
];

export const FEEDBACK_AUDIO_URLS: Readonly<Record<FeedbackCue, string>> = {
  complete: completeSoundUrl,
  create: createSoundUrl,
  delete: deleteSoundUrl,
  reverse: reverseSoundUrl,
};

export type AudioContextLike<
  TBuffer = AudioBuffer,
  TDestination = AudioNode,
> = {
  readonly state: AudioContextState;
  readonly destination: TDestination;
  resume: () => Promise<void>;
  decodeAudioData: (audioData: ArrayBuffer) => Promise<TBuffer>;
  createBufferSource: () => {
    buffer: TBuffer | null;
    connect: (destination: TDestination) => unknown;
    start: (when?: number) => void;
  };
};

export type FeedbackAudioPlayer = {
  preload: () => Promise<void>;
  play: (cue: FeedbackCue) => Promise<boolean>;
};

type FetchLike = (input: string) => Promise<{
  ok: boolean;
  arrayBuffer: () => Promise<ArrayBuffer>;
}>;

export type FeedbackAudioOptions<
  TBuffer = AudioBuffer,
  TDestination = AudioNode,
> = {
  urls?: Readonly<Record<FeedbackCue, string>>;
  createAudioContext?: () => AudioContextLike<TBuffer, TDestination> | null;
  fetchImpl?: FetchLike | null;
};

const AudioContextLikeSchema = z.custom<AudioContextLike>((value) => {
  if (typeof value !== "object" || value === null) return false;
  const required = ["resume", "decodeAudioData", "createBufferSource"];
  return required.every(
    (method) => typeof Reflect.get(value, method) === "function",
  );
});

function defaultAudioContext(): AudioContextLike | null {
  if (typeof globalThis.AudioContext === "function") {
    return new globalThis.AudioContext();
  }
  const webkitCtor: unknown = Reflect.get(globalThis, "webkitAudioContext");
  if (typeof webkitCtor === "function") {
    const parsed = AudioContextLikeSchema.safeParse(
      Reflect.construct(webkitCtor, []),
    );
    return parsed.success ? parsed.data : null;
  }
  return null;
}

function defaultFetch(): FetchLike | null {
  return typeof globalThis.fetch === "function"
    ? (url) => globalThis.fetch(url, { signal: AbortSignal.timeout(15_000) })
    : null;
}

function cloneArrayBuffer(source: ArrayBuffer): ArrayBuffer {
  const copy = new Uint8Array(source.byteLength);
  copy.set(new Uint8Array(source));
  return copy.buffer;
}

const COMMAND_CUES: Partial<Record<SyncCommand["type"], FeedbackCue>> = {
  TaskAdd: "create",
  TaskComplete: "complete",
  TaskDelete: "delete",
  TaskUncomplete: "reverse",
};

export function cueForCommand(command: SyncCommand): FeedbackCue | null {
  return COMMAND_CUES[command.type] ?? null;
}

export function createFeedbackAudioPlayer<
  TBuffer = AudioBuffer,
  TDestination = AudioNode,
>(
  options: FeedbackAudioOptions<TBuffer, TDestination> = {},
): FeedbackAudioPlayer {
  const urls = options.urls ?? FEEDBACK_AUDIO_URLS;
  const fetchImpl =
    options.fetchImpl === undefined ? defaultFetch() : options.fetchImpl;

  type ActiveContext =
    | AudioContextLike<TBuffer, TDestination>
    | AudioContextLike;
  let context: ActiveContext | null | undefined;
  const rawBytes = new Map<FeedbackCue, Promise<ArrayBuffer | null>>();
  const decodedBuffers = new Map<
    FeedbackCue,
    Promise<TBuffer | AudioBuffer | null>
  >();

  function ensureContext(): ActiveContext | null {
    if (context !== undefined) return context;
    try {
      context =
        options.createAudioContext === undefined
          ? defaultAudioContext()
          : options.createAudioContext();
    } catch {
      context = null;
    }
    return context;
  }

  async function fetchRaw(cue: FeedbackCue): Promise<ArrayBuffer | null> {
    if (fetchImpl === null) return null;
    try {
      const response = await fetchImpl(urls[cue]);
      return response.ok ? await response.arrayBuffer() : null;
    } catch {
      return null;
    }
  }

  function loadRaw(cue: FeedbackCue): Promise<ArrayBuffer | null> {
    const existing = rawBytes.get(cue);
    if (existing !== undefined) return existing;
    const pending = fetchRaw(cue);
    rawBytes.set(cue, pending);
    return pending;
  }

  async function decodeCue(
    cue: FeedbackCue,
    activeContext: ActiveContext,
  ): Promise<TBuffer | AudioBuffer | null> {
    try {
      const bytes = await loadRaw(cue);
      if (bytes === null) return null;
      return await activeContext.decodeAudioData(cloneArrayBuffer(bytes));
    } catch {
      return null;
    }
  }

  function loadBuffer(
    cue: FeedbackCue,
    activeContext: ActiveContext,
  ): Promise<TBuffer | AudioBuffer | null> {
    const existing = decodedBuffers.get(cue);
    if (existing !== undefined) return existing;
    const pending = decodeCue(cue, activeContext);
    decodedBuffers.set(cue, pending);
    return pending;
  }

  async function preload(): Promise<void> {
    const activeContext = ensureContext();
    if (activeContext === null) return;
    await Promise.all(
      FEEDBACK_CUES.map((cue) => loadBuffer(cue, activeContext)),
    );
  }

  async function play(cue: FeedbackCue): Promise<boolean> {
    const activeContext = ensureContext();
    if (activeContext === null) return false;
    try {
      if (activeContext.state === "suspended") {
        await activeContext.resume();
      }
      const buffer = await loadBuffer(cue, activeContext);
      if (buffer === null) return false;
      const source = activeContext.createBufferSource();
      Reflect.set(source, "buffer", buffer);
      Reflect.apply(source.connect, source, [activeContext.destination]);
      source.start(0);
      return true;
    } catch {
      return false;
    }
  }

  return { preload, play };
}

export const feedbackAudio: FeedbackAudioPlayer = createFeedbackAudioPlayer();
