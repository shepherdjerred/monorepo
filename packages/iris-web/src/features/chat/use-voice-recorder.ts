import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useScreenWakeLock } from "#src/features/mobile/use-pwa-native.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export type VoiceRecorderStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "transcribing";
export type VoiceRecorderState = {
  readonly supported: boolean;
  readonly status: VoiceRecorderStatus;
  readonly elapsedSec: number;
  readonly error: string | null;
  readonly toggle: () => void;
  readonly cancel: () => void;
  readonly clearError: () => void;
};

const TRANSCRIBE_TIMEOUT_MS = 30_000;
const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
] as const;
const TranscribeSuccessSchema = z.object({ text: z.string() });
const TranscribeErrorSchema = z.object({ error: z.string().min(1) });
const MIC_DOM_ERRORS: Readonly<Record<string, string>> = {
  NotAllowedError: "Microphone permission denied.",
  SecurityError: "Microphone permission denied.",
  NotFoundError: "No microphone device found.",
  NotReadableError: "Microphone is busy or unavailable.",
};
function hasPropFn(v: unknown, key: string): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof Reflect.get(v, key) === "function"
  );
}
function detectVoiceSupport(): boolean {
  return (
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    hasPropFn(Reflect.get(navigator, "mediaDevices"), "getUserMedia")
  );
}
function pickAudioMimeType(): string | undefined {
  return typeof MediaRecorder.isTypeSupported === "function"
    ? MIME_CANDIDATES.find((c) => MediaRecorder.isTypeSupported(c))
    : undefined;
}
function filenameForMimeType(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("mp4") || lower.includes("m4a")) return "voice.m4a";
  return lower.includes("ogg") ? "voice.ogg" : "voice.webm";
}
function stopMediaStream(stream: MediaStream | null): void {
  if (stream === null) return;
  for (const track of stream.getTracks()) track.stop();
}
function stopRecorderSafely(recorder: MediaRecorder | null): void {
  if (recorder === null || recorder.state === "inactive") return;
  try {
    recorder.stop();
  } catch {
    // Ignore recorder shutdown races.
  }
}
function formatMicError(error: unknown): string {
  if (error instanceof DOMException) {
    const mapped = MIC_DOM_ERRORS[error.name];
    if (mapped !== undefined) return mapped;
  }
  return error instanceof Error
    ? error.message
    : "Could not access microphone.";
}
function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException || error instanceof Error) &&
    error.name === "AbortError"
  );
}
async function transcribeAudioBlob(
  blob: Blob,
  mimeType: string,
  signal: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append("file", blob, filenameForMimeType(mimeType));
  const res = await fetch("/api/transcribe", {
    method: "POST",
    body: form,
    signal,
  });
  const raw: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = TranscribeErrorSchema.safeParse(raw);
    throw new Error(
      err.success
        ? err.data.error
        : `Transcription failed (${String(res.status)})`,
    );
  }
  return TranscribeSuccessSchema.parse(raw).text.trim();
}
function formatTranscribeError(err: unknown, timedOut: boolean): string | null {
  if (timedOut) return "Transcription timed out. Please try again.";
  if (isAbortError(err)) return null;
  return err instanceof Error ? err.message : "Audio transcription failed.";
}
async function runTranscription(ctx: {
  readonly chunks: readonly Blob[];
  readonly mimeType: string;
  readonly abortRef: { current: AbortController | null };
  readonly onTranscriptRef: { current: (text: string) => void };
  readonly isCurrent: () => boolean;
  readonly setVoiceStatus: (next: VoiceRecorderStatus) => void;
  readonly setError: (msg: string) => void;
  readonly resetIdle: () => void;
}): Promise<void> {
  const controller = new AbortController();
  const state = { timedOut: false };
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    if (!ctx.isCurrent()) return;
    const blob = new Blob([...ctx.chunks], { type: ctx.mimeType });
    if (blob.size === 0) {
      ctx.setError("No audio was recorded.");
      return;
    }
    ctx.setVoiceStatus("transcribing");
    ctx.abortRef.current = controller;
    timeoutId = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, TRANSCRIBE_TIMEOUT_MS);
    const text = await transcribeAudioBlob(
      blob,
      ctx.mimeType,
      controller.signal,
    );
    if (!ctx.isCurrent()) return;
    if (text === "") ctx.setError("No speech detected.");
    else {
      ctx.onTranscriptRef.current(text);
      announceStatus("Voice dictation inserted.");
    }
  } catch (error_) {
    const msg = ctx.isCurrent()
      ? formatTranscribeError(error_, state.timedOut)
      : null;
    if (msg !== null) ctx.setError(msg);
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (ctx.abortRef.current === controller) ctx.abortRef.current = null;
    if (ctx.isCurrent()) ctx.resetIdle();
  }
}

export function formatVoiceElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(safe / 60))}:${String(safe % 60).padStart(2, "0")}`;
}
export function useVoiceRecorder(options: {
  readonly onTranscript: (text: string) => void;
}): VoiceRecorderState {
  const [supported] = useState(detectVoiceSupport);
  const [status, setStatus] = useState<VoiceRecorderStatus>("idle");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const onTranscriptRef = useLatestRef(options.onTranscript);
  const statusRef = useRef<VoiceRecorderStatus>("idle");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);
  const sessionTokenRef = useRef(0);
  useScreenWakeLock(status === "recording");
  const setVoiceStatus = useCallback((next: VoiceRecorderStatus) => {
    statusRef.current = next;
    if (mountedRef.current) setStatus(next);
  }, []);
  const clearTimer = useCallback(() => {
    if (timerRef.current === null) return;
    clearInterval(timerRef.current);
    timerRef.current = null;
  }, []);
  const resetIdle = useCallback((err?: string) => {
    statusRef.current = "idle";
    if (!mountedRef.current) return;
    setStatus("idle");
    setElapsedSec(0);
    if (err !== undefined) setError(err);
  }, []);
  const cleanupCapture = useCallback(
    (stopRec: boolean) => {
      clearTimer();
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (stopRec) stopRecorderSafely(rec);
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    },
    [clearTimer],
  );
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionTokenRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      cleanupCapture(true);
    };
  }, [cleanupCapture]);
  const isCurrent = useCallback(
    (token: number) => mountedRef.current && sessionTokenRef.current === token,
    [],
  );
  const start = useCallback(async () => {
    if (!supported || statusRef.current !== "idle") return;
    const token = sessionTokenRef.current + 1;
    sessionTokenRef.current = token;
    setVoiceStatus("requesting");
    setError(null);
    setElapsedSec(0);
    chunksRef.current = [];
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isCurrent(token)) {
        stopMediaStream(stream);
        return;
      }
      const preferredMime = pickAudioMimeType();
      const rec =
        preferredMime === undefined
          ? new MediaRecorder(stream)
          : new MediaRecorder(stream, { mimeType: preferredMime });
      streamRef.current = stream;
      recorderRef.current = rec;
      rec.addEventListener("dataavailable", (e) => {
        if (isCurrent(token) && e.data.size > 0) chunksRef.current.push(e.data);
      });
      rec.addEventListener("error", () => {
        if (
          !isCurrent(token) ||
          (recorderRef.current !== null && recorderRef.current !== rec)
        )
          return;
        cleanupCapture(false);
        resetIdle("Audio recording failed.");
      });
      rec.addEventListener("stop", () => {
        const activeStream = streamRef.current;
        if (recorderRef.current === rec) {
          streamRef.current = null;
          recorderRef.current = null;
        }
        clearTimer();
        stopMediaStream(activeStream);
        if (!isCurrent(token)) return;
        const mimeType =
          rec.mimeType === "" ? (preferredMime ?? "audio/webm") : rec.mimeType;
        const chunks = chunksRef.current;
        chunksRef.current = [];
        void runTranscription({
          chunks,
          mimeType,
          abortRef,
          onTranscriptRef,
          isCurrent: () => isCurrent(token),
          setVoiceStatus,
          setError,
          resetIdle,
        });
      });
      rec.start(250);
      setVoiceStatus("recording");
      announceStatus("Recording voice dictation.");
      const startedAt = Date.now();
      timerRef.current = setInterval(() => {
        if (mountedRef.current)
          setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 500);
    } catch (error_) {
      stopMediaStream(stream);
      if (isCurrent(token)) {
        cleanupCapture(false);
        resetIdle(formatMicError(error_));
      }
    }
  }, [
    cleanupCapture,
    clearTimer,
    isCurrent,
    onTranscriptRef,
    resetIdle,
    setVoiceStatus,
    supported,
  ]);
  const stop = useCallback(() => {
    clearTimer();
    const rec = recorderRef.current;
    try {
      if (rec !== null && rec.state !== "inactive") {
        rec.stop();
        return;
      }
    } catch {
      // Fall through to capture cleanup below.
    }
    cleanupCapture(false);
    resetIdle();
  }, [cleanupCapture, clearTimer, resetIdle]);
  const cancel = useCallback(() => {
    const wasTranscribing = statusRef.current === "transcribing";
    sessionTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    chunksRef.current = [];
    cleanupCapture(true);
    resetIdle();
    announceStatus(
      wasTranscribing
        ? "Voice transcription cancelled."
        : "Voice recording cancelled.",
    );
  }, [cleanupCapture, resetIdle]);
  const toggle = useCallback(() => {
    if (statusRef.current === "idle") void start();
    else if (statusRef.current === "recording") stop();
  }, [start, stop]);
  const clearError = useCallback(() => {
    setError(null);
  }, []);
  return { supported, status, elapsedSec, error, toggle, cancel, clearError };
}
