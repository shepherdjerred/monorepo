import { testScoutUserId } from "#src/testing/test-ids.ts";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { DiscordAccountIdSchema } from "@scout-for-lol/data";

const mocks = vi.hoisted(() => ({
  reserveExploreAudio: vi.fn(),
  settleExploreAudio: vi.fn(),
  releaseExploreAudio: vi.fn(),
  transcribeVoiceQuestion: vi.fn(),
  synthesizeVoiceAnswer: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("@sentry/bun", () => ({
  captureException: mocks.captureException,
}));

vi.mock("#src/explore/spending/ledger.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  reserveExploreAudio: mocks.reserveExploreAudio,
  settleExploreAudio: mocks.settleExploreAudio,
  releaseExploreAudio: mocks.releaseExploreAudio,
}));

vi.mock(
  "@shepherdjerred/voice-assistant/openai-audio.ts",
  async (importOriginal) => ({
    ...(await importOriginal()),
    transcribeVoiceQuestion: mocks.transcribeVoiceQuestion,
    synthesizeVoiceAnswer: mocks.synthesizeVoiceAnswer,
  }),
);

const { ExploreBudgetError } = await import("#src/explore/spending/ledger.ts");
const {
  SPEECH_BYTES_PER_MS,
  SPEECH_MS_PER_CHARACTER,
  holdAudio,
  pcm16kDurationMs,
  releaseAudio,
  settleAudio,
  speakHeld,
  transcribeHeld,
} = await import("#src/lib/voice-audio-spend.ts");

const OWNER_DISCORD_ID = DiscordAccountIdSchema.parse("160509172704739328");
const OWNER = testScoutUserId(OWNER_DISCORD_ID);
const PAYER = { userId: OWNER, pool: "server" } as const;
const RUN_ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reserveExploreAudio.mockImplementation(
    (input: { model: string; audioMs: number }) =>
      Promise.resolve({
        id: `hold-${input.model}`,
        model: input.model,
        amount: 10,
      }),
  );
  mocks.settleExploreAudio.mockResolvedValue(undefined);
  mocks.releaseExploreAudio.mockResolvedValue(undefined);
  mocks.transcribeVoiceQuestion.mockResolvedValue("hey scout who wins");
  mocks.synthesizeVoiceAnswer.mockResolvedValue(new Uint8Array(48_000));
});

describe("voice-audio-spend", () => {
  test("computes 16 kHz PCM duration in milliseconds", () => {
    expect(pcm16kDurationMs(new Float32Array(16_000))).toBe(1000);
    expect(pcm16kDurationMs(new Float32Array(3200))).toBe(200);
    expect(pcm16kDurationMs(new Float32Array(0))).toBe(0);
  });

  test("holdAudio returns null on ExploreBudgetError and propagates other errors", async () => {
    mocks.reserveExploreAudio.mockRejectedValueOnce(new ExploreBudgetError());
    expect(await holdAudio(PAYER, "gpt-4o-transcribe", 500)).toBeNull();

    mocks.reserveExploreAudio.mockRejectedValueOnce(new Error("db down"));
    await expect(holdAudio(PAYER, "gpt-4o-transcribe", 500)).rejects.toThrow(
      "db down",
    );
  });

  test("settleAudio and releaseAudio report ledger failures without throwing", async () => {
    const hold = { id: "hold-1", model: "gpt-4o-mini-tts" as const, amount: 5 };
    mocks.settleExploreAudio.mockRejectedValueOnce(new Error("settle broke"));
    mocks.releaseExploreAudio.mockRejectedValueOnce(new Error("release broke"));

    await settleAudio(hold, RUN_ID, 250);
    await releaseAudio(hold);

    expect(mocks.captureException).toHaveBeenCalledTimes(2);
  });

  test("transcribeHeld holds, transcribes, and settles immediately by default", async () => {
    const pcm16k = new Float32Array(3200);
    const result = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k,
      runId: RUN_ID,
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({
      ok: true,
      transcript: "hey scout who wins",
    });
    expect(mocks.reserveExploreAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: OWNER,
        model: "gpt-4o-transcribe",
        audioMs: 200,
      }),
    );
    expect(mocks.settleExploreAudio).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-4o-transcribe" }),
      { audioMs: 200, runId: RUN_ID },
    );
    if (result.ok) {
      await result.settle(RUN_ID);
      expect(mocks.settleExploreAudio).toHaveBeenCalledTimes(1);
    }
  });

  test("transcribeHeld defers settlement until settle() is called once when deferSettle is true", async () => {
    const result = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k: new Float32Array(1600),
      durationMs: 100,
      deferSettle: true,
      signal: new AbortController().signal,
    });

    expect(result.ok).toBe(true);
    expect(mocks.settleExploreAudio).not.toHaveBeenCalled();
    if (!result.ok) throw new Error("expected transcription success");

    await result.settle(RUN_ID);
    await result.settle("ignored-second-call");
    expect(mocks.settleExploreAudio).toHaveBeenCalledTimes(1);
    expect(mocks.settleExploreAudio).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-4o-transcribe" }),
      { audioMs: 100, runId: RUN_ID },
    );
  });

  test("transcribeHeld refuses before calling provider when ledger budget is exhausted", async () => {
    mocks.reserveExploreAudio.mockRejectedValueOnce(new ExploreBudgetError());

    const result = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k: new Float32Array(1600),
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ ok: false, reason: "budget", source: "ledger" });
    expect(mocks.transcribeVoiceQuestion).not.toHaveBeenCalled();
    expect(mocks.releaseExploreAudio).not.toHaveBeenCalled();
  });

  test("transcribeHeld releases hold on provider failure, provider quota exhaustion, and abort", async () => {
    mocks.transcribeVoiceQuestion.mockRejectedValueOnce(new Error("HTTP 500"));
    const failed = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k: new Float32Array(1600),
      signal: new AbortController().signal,
    });
    expect(failed).toMatchObject({
      ok: false,
      reason: "failed",
      source: "provider",
    });

    mocks.transcribeVoiceQuestion.mockRejectedValueOnce(
      Object.assign(new Error("HTTP 429"), { code: "insufficient_quota" }),
    );
    const quota = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k: new Float32Array(1600),
      signal: new AbortController().signal,
    });
    expect(quota).toMatchObject({
      ok: false,
      reason: "budget",
      source: "provider",
    });

    const controller = new AbortController();
    mocks.transcribeVoiceQuestion.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new Error("aborted"));
    });
    const aborted = await transcribeHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      pcm16k: new Float32Array(1600),
      signal: controller.signal,
    });
    expect(aborted).toMatchObject({
      ok: false,
      reason: "aborted",
      source: "provider",
    });

    expect(mocks.releaseExploreAudio).toHaveBeenCalledTimes(3);
    expect(mocks.settleExploreAudio).not.toHaveBeenCalled();
  });

  test("speakHeld holds worst-case duration, synthesizes, and settles at actual PCM length", async () => {
    const text = "Build Zhonya's.";
    const pcm = new Uint8Array(48_000);
    mocks.synthesizeVoiceAnswer.mockResolvedValueOnce(pcm);

    const result = await speakHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      runId: RUN_ID,
      text,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ ok: true, pcm });
    expect(mocks.reserveExploreAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: OWNER,
        model: "gpt-4o-mini-tts",
        audioMs: text.length * SPEECH_MS_PER_CHARACTER,
      }),
    );
    expect(mocks.settleExploreAudio).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-4o-mini-tts" }),
      { audioMs: pcm.byteLength / SPEECH_BYTES_PER_MS, runId: RUN_ID },
    );
  });

  test("speakHeld refuses before synthesis when ledger budget is exhausted and releases hold on error", async () => {
    mocks.reserveExploreAudio.mockRejectedValueOnce(new ExploreBudgetError());
    const budgeted = await speakHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      text: "Hello",
      signal: new AbortController().signal,
    });
    expect(budgeted).toEqual({ ok: false, reason: "budget", source: "ledger" });
    expect(mocks.synthesizeVoiceAnswer).not.toHaveBeenCalled();

    mocks.synthesizeVoiceAnswer.mockRejectedValueOnce(new Error("HTTP 500"));
    const failed = await speakHeld({
      payer: PAYER,
      credential: { apiKey: "sk-test" },
      text: "Hello",
      signal: new AbortController().signal,
    });
    expect(failed).toMatchObject({
      ok: false,
      reason: "failed",
      source: "provider",
    });
    expect(mocks.releaseExploreAudio).toHaveBeenCalledTimes(1);
    expect(mocks.settleExploreAudio).not.toHaveBeenCalled();
  });
});

describe("voice-audio-spend provider endpoint", () => {
  test("the gateway endpoint and caller header reach both provider calls", async () => {
    const credential = {
      apiKey: "scout-virtual-key",
      baseUrl: "http://llm-gateway.test:7480/openai",
      headers: { "X-LLM-Caller": "scout-beta-voice" },
    };
    await transcribeHeld({
      payer: PAYER,
      credential,
      pcm16k: new Float32Array(1600),
      signal: new AbortController().signal,
    });
    await speakHeld({
      payer: PAYER,
      credential,
      text: "Ahri wins.",
      signal: new AbortController().signal,
    });

    expect(mocks.transcribeVoiceQuestion).toHaveBeenCalledWith(
      expect.objectContaining(credential),
    );
    expect(mocks.synthesizeVoiceAnswer).toHaveBeenCalledWith(
      expect.objectContaining(credential),
    );
  });
});
