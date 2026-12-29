import type Davey from "@snazzah/davey";
import type { SupportedEncryptionModes } from "../../utils.js";

/**
 * Structural contract between voice connections and their owning {@link ../Streamer.js Streamer},
 * extracted into a leaf module so `BaseMediaConnection` does not depend on `Streamer`.
 */
export type StreamerHost = {
  readonly opts: Record<string, unknown>;
  sendOpcode(code: number, data: unknown): void;
};

export type WebRtcParameters = {
  address: string;
  port: number;
  audioSsrc: number;
  videoSsrc: number;
  rtxSsrc: number;
  supportedEncryptionModes: SupportedEncryptionModes[];
};

export type VideoAttributes = {
  width: number;
  height: number;
  fps: number;
};

/**
 * Structural contract between {@link ./WebRtcWrapper.js WebRtcConnWrapper} and its owning
 * {@link ./BaseMediaConnection.js BaseMediaConnection}, extracted into a leaf module to break
 * the mutual import cycle between the transport wrapper and the voice gateway connection.
 */
export type MediaConnectionHost = {
  readonly webRtcParams: WebRtcParameters | null;
  readonly receiveAudio: boolean;
  readonly daveReady: boolean;
  readonly daveRequired: boolean;
  readonly daveSession: Davey.DaveSession | undefined;
  handleIncomingAudioPacket(packet: Uint8Array): void;
  setSpeaking(speaking: boolean): void;
  setVideoAttributes(enabled: false): void;
  setVideoAttributes(enabled: true, attr: VideoAttributes): void;
  setVideoAttributes(enabled: boolean, attr?: VideoAttributes): void;
};
