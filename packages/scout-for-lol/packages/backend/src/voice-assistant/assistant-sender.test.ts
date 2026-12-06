import { describe, expect, test } from "vitest";
import {
  assistantAudioTransport,
  type AssistantVoiceConnection,
} from "#src/voice-assistant/assistant-sender.ts";

function fakeConnection(
  calls: string[],
  packets: Buffer[] = [],
): AssistantVoiceConnection {
  return {
    setSpeaking: (enabled) => {
      calls.push(`setSpeaking:${String(enabled)}`);
    },
    playOpusPacket: (buffer) => {
      calls.push("playOpusPacket");
      packets.push(buffer);
    },
  };
}

describe("assistantAudioTransport", () => {
  test("setAssistantSpeaking forwards true and false directly to the connection", async () => {
    const calls: string[] = [];
    const transport = assistantAudioTransport(fakeConnection(calls));

    await transport.setAssistantSpeaking(true);
    await transport.setAssistantSpeaking(false);

    expect(calls).toEqual(["setSpeaking:true", "setSpeaking:false"]);
  });

  test("sendAssistantOpus forwards the packet unmodified", () => {
    const calls: string[] = [];
    const packets: Buffer[] = [];
    const transport = assistantAudioTransport(fakeConnection(calls, packets));

    transport.sendAssistantOpus(new Uint8Array([1, 2, 3]));

    expect(calls).toEqual(["playOpusPacket"]);
    expect(packets).toHaveLength(1);
    expect([...(packets[0] ?? [])]).toEqual([1, 2, 3]);
  });
});
