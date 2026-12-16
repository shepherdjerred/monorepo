import { describe, expect, it } from "vitest";
import { matchTranscriptAgentKey } from "#domain/transcript-agent.ts";

const KEYS = [
  "claude-code:sess-123",
  "codex:other-session",
  "cursor:sess-123",
] as const;

describe("matchTranscriptAgentKey", () => {
  it("uses the session id after the agent key prefix when exactly one key matches", () => {
    expect(matchTranscriptAgentKey("claude", "other-session", KEYS)).toBe(
      "codex:other-session",
    );
    expect(
      matchTranscriptAgentKey("claude", "projects/sess-123.jsonl", [
        "claude-code:sess-123",
      ]),
    ).toBe("claude-code:sess-123");
    expect(
      matchTranscriptAgentKey("claude-code", "sess-123", [
        "claude-code:sess-123",
        "codex:elsewhere",
      ]),
    ).toBe("claude-code:sess-123");
  });

  it("leaves agentKey unset when the source id matches more than one agent", () => {
    expect(matchTranscriptAgentKey("claude", "sess-123", KEYS)).toBeNull();
    expect(
      matchTranscriptAgentKey("claude", "projects/sess-123.jsonl", KEYS),
    ).toBeNull();
    expect(matchTranscriptAgentKey("claude", "missing", KEYS)).toBeNull();
  });

  it("prefers an exact source id or source:sourceId key over a shared session suffix", () => {
    expect(matchTranscriptAgentKey("claude-code", "sess-123", KEYS)).toBe(
      "claude-code:sess-123",
    );
    expect(
      matchTranscriptAgentKey("archive", "claude-code:sess-123", KEYS),
    ).toBe("claude-code:sess-123");
  });
});
