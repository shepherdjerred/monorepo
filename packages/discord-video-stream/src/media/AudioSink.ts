/**
 * Where an {@link ./AudioStream.js AudioStream} hands each paced Opus frame.
 *
 * {@link ../client/voice/WebRtcWrapper.js WebRtcConnWrapper} satisfies this structurally, so the
 * default (send straight to the connection) needs no wrapper and no type assertion. A consumer that
 * wants to sit in front of the transport — to apply gain, or to mix a second source into the same
 * RTP stream — passes its own implementation as {@link ../media/newApi.js PlayStreamOptions.audioSink}
 * and forwards to the connection itself.
 *
 * `sendAudioFrame` returns whether the frame actually went out. A sink that drops a frame — no RTP
 * packetizer installed, transport not connected — must say so: the pacer keeps running either way,
 * so a silent `false` is a whole track "playing" to silence while playback reports a clean end.
 */
export type AudioFrameSink = {
  sendAudioFrame(frame: Buffer, frametimeMs: number): boolean;
};

/**
 * Why the transport refused the last audio frame. Finite by construction: consumers use it as a
 * log field and in recovery decisions, never as free text.
 *
 * - `not_ready`: the peer connection is not in the `connected` state.
 * - `no_packetizer`: the join installed no outbound audio packetizer.
 * - `dave_pending`: Discord requires DAVE and the session has no sender key to encrypt with.
 */
export type AudioSendDropReason = "not_ready" | "no_packetizer" | "dave_pending";

/**
 * An {@link AudioFrameSink} that can also say why it refused its most recent frame. The boolean
 * result stays the contract the pacer and the send-side watchdog rely on; the reason is diagnosis
 * layered on top of it. `null` until a frame is refused, and again after the next frame lands.
 */
export type ReportingAudioFrameSink = AudioFrameSink & {
  readonly lastAudioDropReason: AudioSendDropReason | null;
};
