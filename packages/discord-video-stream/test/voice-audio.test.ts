import { describe, expect, test } from "vitest";
import { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import {
  parseRtpPacket,
  prepareReceivedOpus,
  voiceAudioSdpDirection,
} from "../src/client/voice/BaseMediaConnection.ts";
import { VoiceConnection } from "../src/client/voice/VoiceConnection.ts";
import {
  Streamer,
  voiceStateAudioFlags,
} from "../src/client/Streamer.ts";
import {
  advanceRtpTimestamp,
  prepareAssistantOpus,
} from "../src/client/voice/WebRtcWrapper.ts";
import type {
  VoiceDaveObservation,
  VoiceReceivePacketObservation,
  VoiceReceiveStateObservation,
  VoiceSpeakingObservation,
} from "../src/client/voice/VoiceReceiveObserver.ts";

function rtpPacket(options: {
  ssrc: number;
  payload: number[];
  extension?: number[];
  padding?: number;
}): Uint8Array {
  const extension = options.extension ?? [];
  const padding = options.padding ?? 0;
  const header = new Uint8Array(12 + (extension.length > 0 ? 4 + extension.length : 0));
  header[0] = 0x80 | (extension.length > 0 ? 0x10 : 0) | (padding > 0 ? 0x20 : 0);
  header[1] = 120;
  const view = new DataView(header.buffer);
  view.setUint32(8, options.ssrc);
  if (extension.length > 0) {
    view.setUint16(12, 0xbede);
    view.setUint16(14, extension.length / 4);
    header.set(extension, 16);
  }
  const packet = new Uint8Array(header.length + options.payload.length + padding);
  packet.set(header);
  packet.set(options.payload, header.length);
  if (padding > 0) packet[packet.length - 1] = padding;
  return packet;
}

describe("voice RTP parsing", () => {
  test("extracts SSRC and Opus payload", () => {
    expect(parseRtpPacket(rtpPacket({ ssrc: 42, payload: [1, 2, 3] }))).toEqual({
      ssrc: 42,
      payload: new Uint8Array([1, 2, 3]),
    });
  });

  test("skips header extensions and padding", () => {
    const parsed = parseRtpPacket(
      rtpPacket({ ssrc: 99, payload: [8, 9], extension: [1, 2, 3, 4], padding: 4 }),
    );
    expect(parsed).toEqual({ ssrc: 99, payload: new Uint8Array([8, 9]) });
  });

  test("returns the payload as a view over the packet, not a copy", () => {
    const packet = rtpPacket({ ssrc: 7, payload: [5, 6, 7] });
    const parsed = parseRtpPacket(packet);
    expect(parsed.payload.buffer).toBe(packet.buffer);
    parsed.payload.fill(0);
    // Zeroing the payload view erases exactly the voice bytes inside the packet.
    expect(packet.subarray(12)).toEqual(new Uint8Array([0, 0, 0]));
  });

  test("rejects short packets before reading the RTP header", () => {
    expect(() => parseRtpPacket(new Uint8Array([0x80]))).toThrow("Invalid RTP packet");
  });

  test("rejects invalid RTP header boundaries", () => {
    const wrongVersion = new Uint8Array(12);
    expect(() => parseRtpPacket(wrongVersion)).toThrow("Invalid RTP packet");

    const truncatedCsrcList = new Uint8Array(12);
    truncatedCsrcList[0] = 0x81;
    expect(() => parseRtpPacket(truncatedCsrcList)).toThrow("Invalid RTP CSRC list");

    const truncatedExtensionHeader = new Uint8Array(12);
    truncatedExtensionHeader[0] = 0x90;
    expect(() => parseRtpPacket(truncatedExtensionHeader)).toThrow(
      "Invalid RTP extension header",
    );

    const truncatedExtensionPayload = new Uint8Array(16);
    truncatedExtensionPayload[0] = 0x90;
    new DataView(truncatedExtensionPayload.buffer).setUint16(14, 1);
    expect(() => parseRtpPacket(truncatedExtensionPayload)).toThrow(
      "Invalid RTP payload offset",
    );
  });

  test("rejects invalid RTP padding boundaries", () => {
    const missingPaddingLength = new Uint8Array(12);
    missingPaddingLength[0] = 0xa0;
    expect(() => parseRtpPacket(missingPaddingLength)).toThrow("Invalid RTP padding");

    const excessivePadding = new Uint8Array(12);
    excessivePadding[0] = 0xa0;
    excessivePadding[11] = 13;
    expect(() => parseRtpPacket(excessivePadding)).toThrow(
      "Invalid RTP payload length",
    );
  });
});

describe("bidirectional voice policy", () => {
  test("preserves send-only defaults and opts into receive SDP/self-deaf state", () => {
    expect(voiceAudioSdpDirection(false)).toBe("inactive");
    expect(voiceAudioSdpDirection(true)).toBe("sendrecv");
    expect(voiceStateAudioFlags(false)).toEqual({ self_mute: false, self_deaf: true });
    expect(voiceStateAudioFlags(true)).toEqual({ self_mute: false, self_deaf: false });
  });

  test("a send-only connection asks the REMOTE end to receive", () => {
    // The direction is written from Discord's point of view: this SDP is installed as the remote
    // `answer`. For us to send, Discord has to receive — so `recvonly`. `sendonly` would say
    // Discord sends and we listen, leaving the local track unable to send, which is the same
    // silence as `inactive` reached from the other side.
    expect(voiceAudioSdpDirection(false, true)).toBe("recvonly");
    // Symmetric, so it reads the same from either end.
    expect(voiceAudioSdpDirection(true, true)).toBe("sendrecv");
  });

  test("every existing caller negotiates exactly what it always did", () => {
    // The control. Go Live builds its StreamConnection without either option and must keep
    // emitting `inactive`; widening the default would change a working production path.
    expect(voiceAudioSdpDirection(false, false)).toBe("inactive");
    expect(voiceAudioSdpDirection(true, false)).toBe("sendrecv");
  });

  test("maps an SSRC to its speaker and removes it on disconnect", () => {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const connection = new VoiceConnection(
      streamer,
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      { receiveAudio: true },
    );
    const received: { userId: string; opus: Uint8Array }[] = [];
    connection.on("audio", ({ userId, opus }) => received.push({ userId, opus }));
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 42,
      user_id: "speaker-1",
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 42, payload: [1, 2, 3] }),
    );
    expect(received).toEqual([
      { userId: "speaker-1", opus: new Uint8Array([1, 2, 3]) },
    ]);

    connection.handleClientDisconnect("speaker-1");
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 42, payload: [4, 5, 6] }),
    );
    expect(received).toHaveLength(1);
  });

  test("prunes a speaker's stale SSRC on rejoin and clears all mappings on READY", () => {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const connection = new VoiceConnection(
      streamer,
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      { receiveAudio: true },
    );
    const received: { userId: string }[] = [];
    connection.on("audio", ({ userId }) => received.push({ userId }));
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 42,
      user_id: "speaker-1",
    });
    // speaker-1 rejoins with a fresh SSRC; Discord may recycle 42 for someone else without a
    // CLIENT_DISCONNECT, so the old row must not linger to mis-attribute their audio.
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 43,
      user_id: "speaker-1",
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 42, payload: [1, 2, 3] }),
    );
    expect(received).toHaveLength(0);
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 43, payload: [1, 2, 3] }),
    );
    expect(received).toEqual([{ userId: "speaker-1" }]);

    // A renegotiated session starts from a clean speaker table.
    connection.handleReady({
      ssrc: 1,
      ip: "127.0.0.1",
      port: 50_000,
      modes: [],
      experiments: [],
      streams: [{ ssrc: 2, rtx_ssrc: 3 }],
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 43, payload: [4, 5, 6] }),
    );
    expect(received).toHaveLength(1);
  });

  test("reports a malformed packet as audio_error instead of throwing", () => {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const connection = new VoiceConnection(
      streamer,
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      { receiveAudio: true },
    );
    const errors: Error[] = [];
    connection.on("audio_error", (error) => errors.push(error));
    connection.handleIncomingAudioPacket(new Uint8Array(4));
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("RTP");
  });

  test("observes bounded packet outcomes and speaker mappings", () => {
    const packets: VoiceReceivePacketObservation[] = [];
    const speaking: VoiceSpeakingObservation[] = [];
    const dave: VoiceDaveObservation[] = [];
    const receiveStates: VoiceReceiveStateObservation[] = [];
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const connection = new VoiceConnection(
      streamer,
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      {
        receiveAudio: true,
        receiveObserver: {
          onPacket: (observation) => packets.push(observation),
          onSpeaking: (observation) => speaking.push(observation),
          onDaveState: (observation) => dave.push(observation),
          onReceiveState: (observation) => receiveStates.push(observation),
        },
      },
    );

    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 10, payload: [1, 2, 3] }),
    );
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 11,
      user_id: "bot-1",
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 11, payload: [1, 2, 3] }),
    );
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 12,
      user_id: "speaker-1",
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 12, payload: [1, 2, 3] }),
    );
    connection.handleIncomingAudioPacket(new Uint8Array(4));
    connection.handleClientDisconnect("speaker-1");

    expect(packets.map(({ outcome }) => outcome)).toEqual([
      "unmapped-ssrc",
      "self",
      "accepted",
      "malformed",
    ]);
    expect(packets.map(({ packetBytes }) => packetBytes)).toEqual([15, 15, 15, 4]);
    expect(speaking).toEqual([
      { state: "mapped", userId: "bot-1", ssrc: 11, speaking: true },
      { state: "mapped", userId: "speaker-1", ssrc: 12, speaking: true },
      {
        state: "disconnected",
        userId: "speaker-1",
        ssrc: 12,
        speaking: false,
      },
    ]);
    expect(dave).toEqual([
      { protocolVersion: 0, required: false, ready: true },
    ]);
    expect(receiveStates).toEqual([{ ready: false }]);
  });

  test.each([
    {
      name: "reports receive readiness across protocol setup and teardown",
      receiveAudio: true,
      expectedStates: [{ ready: false }, { ready: true }, { ready: false }],
    },
    {
      name: "never reports receive readiness when audio receive is disabled",
      receiveAudio: false,
      expectedStates: [{ ready: false }],
    },
  ])("$name", async ({ receiveAudio, expectedStates }) => {
    const states: VoiceReceiveStateObservation[] = [];
    const connection = new VoiceConnection(
      new Streamer(new DiscordUserGatewayClient()),
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      {
        receiveAudio,
        receiveObserver: {
          onReceiveState: (observation) => states.push(observation),
        },
      },
    );
    await connection.handleProtocolAck({
      audio_codec: "opus",
      video_codec: "H264",
      media_session_id: "media-session",
      dave_protocol_version: 0,
      sdp: "c=IN IP4 127.0.0.1\na=rtcp:5000\na=ice-ufrag:test\na=ice-pwd:test\na=fingerprint:sha-256 test\na=candidate:test",
    });
    connection.stop();
    expect(states).toEqual(expectedStates);
  });

  test("replaces an active observer and replays bounded receive state", async () => {
    const firstPackets: VoiceReceivePacketObservation[] = [];
    const replacementPackets: VoiceReceivePacketObservation[] = [];
    const replacementSpeaking: VoiceSpeakingObservation[] = [];
    const replacementDave: VoiceDaveObservation[] = [];
    const replacementStates: VoiceReceiveStateObservation[] = [];
    const connection = new VoiceConnection(
      new Streamer(new DiscordUserGatewayClient()),
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      {
        receiveAudio: true,
        receiveObserver: {
          onPacket: (observation) => firstPackets.push(observation),
        },
      },
    );
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 42,
      user_id: "speaker-1",
    });
    await connection.handleProtocolAck({
      audio_codec: "opus",
      video_codec: "H264",
      media_session_id: "media-session",
      dave_protocol_version: 0,
      sdp: "c=IN IP4 127.0.0.1\na=rtcp:5000\na=ice-ufrag:test\na=ice-pwd:test\na=fingerprint:sha-256 test\na=candidate:test",
    });

    connection.setReceiveObserver({
      onPacket: (observation) => replacementPackets.push(observation),
      onSpeaking: (observation) => replacementSpeaking.push(observation),
      onDaveState: (observation) => replacementDave.push(observation),
      onReceiveState: (observation) => replacementStates.push(observation),
    });
    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 42, payload: [1, 2, 3] }),
    );

    expect(firstPackets).toEqual([]);
    expect(replacementPackets.map(({ outcome }) => outcome)).toEqual([
      "accepted",
    ]);
    expect(replacementStates).toEqual([{ ready: true }]);
    expect(replacementDave).toEqual([
      { protocolVersion: 0, required: false, ready: true },
    ]);
    expect(replacementSpeaking).toEqual([
      {
        state: "mapped",
        userId: "speaker-1",
        ssrc: 42,
        speaking: true,
      },
    ]);
  });

  test("isolates observer failures from accepted audio delivery", () => {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const connection = new VoiceConnection(
      streamer,
      "guild-1",
      "bot-1",
      "channel-1",
      () => {},
      {
        receiveAudio: true,
        receiveObserver: {
          onPacket: () => {
            throw new Error("observer failed");
          },
        },
      },
    );
    const received: Uint8Array[] = [];
    const errors: Error[] = [];
    connection.on("audio", ({ opus }) => received.push(opus));
    connection.on("audio_error", (error) => errors.push(error));
    connection.handleSpeakingUpdate({
      speaking: 1,
      delay: 0,
      ssrc: 42,
      user_id: "speaker-1",
    });

    connection.handleIncomingAudioPacket(
      rtpPacket({ ssrc: 42, payload: [1, 2, 3] }),
    );

    expect(received).toEqual([new Uint8Array([1, 2, 3])]);
    expect(errors.map(({ message }) => message)).toEqual(["observer failed"]);
  });

  test("decrypts and encrypts only across ready DAVE boundaries", () => {
    const opus = new Uint8Array([1, 2]);
    expect(
      prepareReceivedOpus({
        payload: opus,
        daveProtocolVersion: 0,
        daveReady: false,
      }),
    ).toBe(opus);
    expect(
      prepareReceivedOpus({
        payload: opus,
        daveProtocolVersion: 0,
        daveReady: false,
        davePassthrough: true,
        decrypt: (payload) => new Uint8Array([...payload, 3]),
      }),
    ).toEqual(new Uint8Array([1, 2, 3]));
    expect(
      prepareReceivedOpus({
        payload: opus,
        daveProtocolVersion: 1,
        daveReady: false,
        decrypt: () => new Uint8Array([9]),
      }),
    ).toBeNull();
    expect(
      prepareReceivedOpus({
        payload: opus,
        daveProtocolVersion: 1,
        daveReady: true,
        decrypt: (payload) => new Uint8Array([...payload, 3]),
      }),
    ).toEqual(new Uint8Array([1, 2, 3]));

    const frame = Buffer.from([4, 5]);
    expect(prepareAssistantOpus(frame, false)).toBe(frame);
    expect(
      prepareAssistantOpus(frame, true, (payload) =>
        Buffer.concat([payload, Buffer.from([6])]),
      ),
    ).toEqual(Buffer.from([4, 5, 6]));
    expect(() => prepareAssistantOpus(frame, true)).toThrow("encryption session");
    expect(advanceRtpTimestamp(10_000, 20, 48_000)).toBe(10_960);
  });
});

/**
 * The send half of the audio path: whether a frame reached the transport, and whether the join
 * installed the packetizer that makes that possible. Both were silent before — a connection with no
 * packetizer accepted and discarded every frame, so a whole track could pace out at realtime into
 * nothing while playback reported a clean end.
 */
describe("outbound voice audio", () => {
  /** A VoiceConnection with the private transport/negotiation state a send needs, and no sockets. */
  function connectedVoice() {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const voice = new VoiceConnection(streamer, "guild-1", "bot-1", "channel-1", () => {});
    // The peer connection and the negotiated SSRCs normally arrive over the voice gateway. Standing
    // them in keeps this a unit test of the send path rather than of the handshake.
    voice.webRtcConn["_webRtcConn"] = { state: () => "connected" };
    voice["_webRtcParams"] = {
      address: "127.0.0.1",
      port: 50_000,
      audioSsrc: 11,
      videoSsrc: 12,
      rtxSsrc: 13,
      supportedEncryptionModes: [],
    };
    return voice;
  }

  test("reports a dropped frame when the transport is not connected", () => {
    const streamer = new Streamer(new DiscordUserGatewayClient());
    const voice = new VoiceConnection(streamer, "guild-1", "bot-1", "channel-1", () => {});
    expect(voice.webRtcConn.lastAudioDropReason).toBeNull();
    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(false);
    expect(voice.webRtcConn.lastAudioDropReason).toBe("not_ready");
  });

  test("reports a dropped frame when no audio packetizer is installed", () => {
    const voice = connectedVoice();
    expect(voice.webRtcConn.ready).toBe(true);
    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(false);
    expect(voice.webRtcConn.lastAudioDropReason).toBe("no_packetizer");
  });

  test("reports a dropped frame while DAVE is required and has no sender key", () => {
    const voice = connectedVoice();
    voice.webRtcConn.setAudioPacketizer();
    // Discord negotiated DAVE, but no MLS group has produced a key yet — the state a fresh
    // `initDave()` leaves the session in until the gateway's commit/welcome arrives.
    voice["_daveProtocolVersion"] = 1;
    const packetizer = voice.webRtcConn["_audioPacketizer"];
    const before = packetizer.rtpConfig.timestamp;

    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(false);
    expect(voice.webRtcConn.lastAudioDropReason).toBe("dave_pending");
    // A refused frame must not advance the RTP clock.
    expect(packetizer.rtpConfig.timestamp).toBe(before);
  });

  test("reports a sent frame once the packetizer is installed, and advances the RTP clock", () => {
    const voice = connectedVoice();
    voice.webRtcConn.setAudioPacketizer();
    const packetizer = voice.webRtcConn["_audioPacketizer"];
    const before = packetizer.rtpConfig.timestamp;

    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(true);

    // 20ms at the Opus 48kHz clock rate.
    expect(packetizer.rtpConfig.timestamp - before).toBe(960);
  });

  test("clears the drop reason once a frame lands again", () => {
    const voice = connectedVoice();
    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(false);
    expect(voice.webRtcConn.lastAudioDropReason).toBe("no_packetizer");
    voice.webRtcConn.setAudioPacketizer();

    expect(voice.webRtcConn.sendAudioFrame(Buffer.from([1, 2, 3]), 20)).toBe(true);
    expect(voice.webRtcConn.lastAudioDropReason).toBeNull();
  });
});

describe("joinVoice audio packetizer installation", () => {
  /** Drives joinVoice to the point its ready callback fires, with a fake connection. */
  async function join(options: Record<string, unknown>) {
    const client = new DiscordUserGatewayClient();
    // joinVoice refuses before login; the id is all it reads.
    Object.defineProperty(client, "user", {
      value: { id: "bot-1", username: "bot", tag: "bot" },
    });
    const streamer = new Streamer(client);
    const installs: number[] = [];
    const conn = {
      setAudioPacketizer: () => {
        installs.push(1);
      },
    };
    const joined = streamer.joinVoice("guild-1", "channel-1", options);
    streamer.voiceConnection.ready(conn);
    await joined;
    return installs.length;
  }

  test("installs it for a send-only join", async () => {
    // The whole point of the separate option: no packetizer means sendAudioFrame returns false for
    // every frame, and `receiveAudio` cannot be borrowed to get one without also flipping the SDP
    // direction and self_deaf.
    expect(await join({ sendAudio: true, receiveAudio: false })).toBe(1);
  });

  test("installs it for a receive join, as before", async () => {
    expect(await join({ receiveAudio: true })).toBe(1);
  });

  test("installs it once when both are requested", async () => {
    expect(await join({ receiveAudio: true, sendAudio: true })).toBe(1);
  });

  test("installs nothing for a join that asks for neither", async () => {
    expect(await join({})).toBe(0);
  });
});
