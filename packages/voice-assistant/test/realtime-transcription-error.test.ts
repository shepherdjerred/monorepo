import { describe, expect, test } from "vitest";
import { OpenAIInputTranscriptionError } from "@shepherdjerred/voice-assistant";

describe("OpenAIInputTranscriptionError", () => {
  test("keeps the provider's type and code identifiers and drops its free-text message", () => {
    const error = new OpenAIInputTranscriptionError({
      type: "server_error",
      code: "audio_unprocessable",
      message: "something that could echo what the speaker said",
    });
    expect(error.name).toBe("OpenAIInputTranscriptionError");
    expect(error.errorType).toBe("server_error");
    expect(error.errorCode).toBe("audio_unprocessable");
    expect(error.message).toBe(
      "OpenAI input transcription failed (type=server_error, code=audio_unprocessable)",
    );
    expect(error.message).not.toContain("speaker");
  });

  test("reports absent or non-identifier fields without echoing them", () => {
    expect(new OpenAIInputTranscriptionError(undefined).message).toBe(
      "OpenAI input transcription failed (type=missing, code=missing)",
    );
    const freeText = new OpenAIInputTranscriptionError({
      type: "invalid_request_error",
      code: "hey streambot play something",
    });
    expect(freeText.errorType).toBe("invalid_request_error");
    expect(freeText.errorCode).toBe("unrecognized");
    expect(new OpenAIInputTranscriptionError("plain string").errorType).toBe(
      "missing",
    );
  });
});
