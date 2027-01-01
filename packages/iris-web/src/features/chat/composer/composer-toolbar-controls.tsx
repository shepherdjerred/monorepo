import { ArrowUp, CornerDownLeft, Loader2, Mic, Square, X } from "lucide-react";
import type { PointerEvent } from "react";
import {
  formatVoiceElapsed,
  type VoiceRecorderState,
} from "#src/features/chat/use-voice-recorder.ts";

function preventTouchBlur(event: PointerEvent<HTMLButtonElement>): void {
  if (event.pointerType !== "mouse") event.preventDefault();
}

export function ComposerSubmitControl(props: {
  readonly isMobile: boolean;
  readonly isStreaming: boolean;
  readonly hasContent: boolean;
  readonly uploading: boolean;
  readonly providerBlocked: boolean;
  readonly blockedReason?: string | undefined;
  readonly blockedDescriptionId?: string | undefined;
  readonly onStop: () => void;
  readonly onSteer: () => void;
  readonly onSend: () => void;
}) {
  const touchGuard = props.isMobile ? preventTouchBlur : undefined;
  const sendDisabled =
    !props.hasContent || props.uploading || props.providerBlocked;
  return (
    <>
      {props.isStreaming && props.hasContent ? (
        <button
          type="button"
          className="iris-quiet-btn"
          data-iris-tooltip="Steer next step (⌘↵)"
          onPointerDown={touchGuard}
          onClick={props.onSteer}
        >
          <CornerDownLeft size={13} aria-hidden="true" /> Steer
        </button>
      ) : null}
      {props.isStreaming ? (
        <button
          type="button"
          className="iris-composer-stop"
          aria-label="Stop response"
          data-iris-tooltip="Stop response"
          onClick={props.onStop}
        >
          <Square size={12} fill="currentColor" aria-hidden="true" />
        </button>
      ) : null}
      {!props.isStreaming || props.hasContent ? (
        <button
          type="button"
          className="iris-composer-send"
          aria-label={
            props.providerBlocked
              ? (props.blockedReason ?? "Provider cap reached")
              : props.isStreaming
                ? "Queue after turn"
                : "Send message"
          }
          aria-describedby={props.blockedDescriptionId}
          data-iris-tooltip={
            props.blockedReason ??
            (props.isStreaming ? "Queue after turn (Enter)" : "Send message")
          }
          aria-disabled={sendDisabled}
          onPointerDown={touchGuard}
          onClick={props.onSend}
        >
          <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
      ) : null}
    </>
  );
}

export function ComposerVoiceControl({
  voice,
}: {
  readonly voice: VoiceRecorderState;
}) {
  if (!voice.supported) return null;
  if (voice.status === "recording") {
    return (
      <div className="iris-voice-controls-row">
        <button
          type="button"
          className="iris-icon-btn iris-voice-cancel-btn"
          aria-label="Cancel voice recording"
          data-iris-tooltip="Cancel recording"
          onClick={voice.cancel}
        >
          <X size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-voice-btn"
          aria-label="Stop voice recording"
          data-iris-tooltip="Stop recording and transcribe"
          onClick={voice.toggle}
        >
          <span className="iris-voice-dot" aria-hidden="true" />
          <Square size={10} fill="currentColor" aria-hidden="true" />
          <span className="iris-voice-timer">
            {formatVoiceElapsed(voice.elapsedSec)}
          </span>
        </button>
      </div>
    );
  }
  if (voice.status === "requesting" || voice.status === "transcribing") {
    const req = voice.status === "requesting";
    return (
      <button
        type="button"
        className="iris-icon-btn iris-voice-btn-busy"
        aria-label={
          req ? "Requesting microphone permission" : "Cancel transcription"
        }
        data-iris-tooltip={
          req
            ? "Requesting microphone permission…"
            : "Click or press Esc to cancel transcription"
        }
        aria-busy="true"
        disabled={req}
        onClick={req ? undefined : voice.cancel}
      >
        <Loader2 size={15} className="iris-spin" aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      className="iris-icon-btn"
      aria-label="Dictate voice message"
      data-iris-tooltip="Voice dictation"
      onClick={voice.toggle}
    >
      <Mic size={16} aria-hidden="true" />
    </button>
  );
}
