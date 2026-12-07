import type { SyncCommand } from "@shepherdjerred/facet-protocol";
import { describe, expect, test, vi } from "vitest";
import {
  createFeedbackAudioPlayer,
  cueForCommand,
  FEEDBACK_CUES,
  type AudioContextLike,
  type FeedbackCue,
} from "./feedback-audio.ts";
import { DEFAULT_PREFERENCES } from "#app/preferences.ts";
import { executeWorkspaceCommand } from "#app/workspace-mutations.ts";

type FakeBuffer = { readonly length: number };
type FakeDestination = { readonly kind: "destination" };

function createFakeAudioContext() {
  const started: { buffer: FakeBuffer | null; when: number | undefined }[] = [];
  let decodeCalls = 0;
  let resumeCalls = 0;
  let state: AudioContextState = "suspended";
  const destination: FakeDestination = { kind: "destination" };

  const context: AudioContextLike<FakeBuffer, FakeDestination> = {
    get state() {
      return state;
    },
    destination,
    resume: () => {
      resumeCalls += 1;
      state = "running";
      return Promise.resolve();
    },
    decodeAudioData: (audioData) => {
      decodeCalls += 1;
      return Promise.resolve({ length: audioData.byteLength });
    },
    createBufferSource: () => {
      const node: {
        buffer: FakeBuffer | null;
        connect: () => FakeDestination;
        start: (when?: number) => void;
      } = {
        buffer: null,
        connect: () => destination,
        start: (when?: number) => {
          started.push({ buffer: node.buffer, when });
        },
      };
      return node;
    },
  };

  return {
    context,
    started,
    getDecodeCalls: () => decodeCalls,
    getResumeCalls: () => resumeCalls,
  };
}

describe("feedback audio and sound defaults", () => {
  test("sound preference defaults to ON", () => {
    expect(DEFAULT_PREFERENCES.sound).toBe(true);
  });

  test("preloads all 4 cues once and plays polyphonically without dropping rapid bursts", async () => {
    const fake = createFakeAudioContext();
    const fetchedUrls: string[] = [];
    const urls: Record<FeedbackCue, string> = {
      complete: "/audio/complete.wav",
      create: "/audio/create.wav",
      delete: "/audio/delete.wav",
      reverse: "/audio/reverse.wav",
    };

    const player = createFeedbackAudioPlayer({
      urls,
      createAudioContext: () => fake.context,
      fetchImpl: (url) => {
        fetchedUrls.push(url);
        return Promise.resolve({
          ok: true,
          arrayBuffer: () =>
            Promise.resolve(new Uint8Array([1, 2, 3, url.length]).buffer),
        });
      },
    });

    await player.preload();
    expect(fetchedUrls).toHaveLength(FEEDBACK_CUES.length);
    expect(fake.getDecodeCalls()).toBe(FEEDBACK_CUES.length);

    // Rapid burst of 3 completions + 1 reverse plays 4 overlapping sources.
    const results = await Promise.all([
      player.play("complete"),
      player.play("complete"),
      player.play("complete"),
      player.play("reverse"),
    ]);
    expect(results).toEqual([true, true, true, true]);
    expect(fake.started).toHaveLength(4);
    expect(fake.getResumeCalls()).toBe(1);
    // Cached buffers: no redundant fetches or decodes.
    expect(fetchedUrls).toHaveLength(FEEDBACK_CUES.length);
    expect(fake.getDecodeCalls()).toBe(FEEDBACK_CUES.length);
  });

  test("falls back safely when AudioContext is unavailable", async () => {
    const player = createFeedbackAudioPlayer({
      createAudioContext: () => null,
      fetchImpl: null,
    });
    await expect(player.preload()).resolves.toBeUndefined();
    await expect(player.play("complete")).resolves.toBe(false);
  });

  test("maps task commands to the 4 cues and respects the sound toggle", async () => {
    const played: FeedbackCue[] = [];
    const audio = {
      preload: () => Promise.resolve(),
      play: (cue: FeedbackCue) => {
        played.push(cue);
        return Promise.resolve(true);
      },
    };
    const engine = {
      enqueue: () => Promise.resolve({ uuid: "u-1" }),
      enqueueBatch: () => Promise.resolve([{ uuid: "u-1" }]),
    };
    const onError = vi.fn();

    const commands: SyncCommand[] = [
      { type: "TaskAdd", args: { title: "New", project_id: "" } },
      {
        type: "TaskComplete",
        args: { id: "t-1", completed_at: "2026-11-25T10:00:00Z" },
      },
      { type: "TaskDelete", args: { id: "t-1" } },
      { type: "TaskUncomplete", args: { id: "t-1" } },
      { type: "TaskUpdate", args: { id: "t-1", title: "Renamed" } },
    ];

    expect(commands.map((command) => cueForCommand(command))).toEqual([
      "create",
      "complete",
      "delete",
      "reverse",
      null,
    ]);

    for (const command of commands) {
      await executeWorkspaceCommand({
        engine,
        command,
        onError,
        sound: true,
        audio,
      });
    }
    expect(played).toEqual(["create", "complete", "delete", "reverse"]);

    played.length = 0;
    await executeWorkspaceCommand({
      engine,
      command: {
        type: "TaskComplete",
        args: { id: "t-2", completed_at: "2026-11-25T10:00:00Z" },
      },
      onError,
      sound: false,
      audio,
    });
    expect(played).toEqual([]);
  });
});
