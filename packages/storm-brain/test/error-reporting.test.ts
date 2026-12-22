import type { ErrorEvent } from "@sentry/bun";
import { describe, expect, test } from "vitest";
import { sanitizeBrainError } from "#src/error-reporting.ts";

describe("storm-brain error reporting", () => {
  test("preserves allowed flow tag while stripping sensitive fields and arbitrary tags", () => {
    const event: ErrorEvent = {
      type: undefined,
      user: { username: "Alice" },
      extra: { prompt: "private chat line" },
      tags: { flow: "welcome", player: "Alice" },
      exception: {
        values: [{ type: "Error", value: "secret prompt details" }],
      },
    };

    const sanitized = sanitizeBrainError(event);
    expect(sanitized.tags).toEqual({ flow: "welcome" });
    expect(sanitized.user).toBeUndefined();
    expect(sanitized.extra).toBeUndefined();
    expect(sanitized.exception?.values?.[0]?.value).toBe(
      "Storm brain error (details redacted)",
    );
  });

  test("drops unknown or untrusted flow tag values", () => {
    const event: ErrorEvent = {
      type: undefined,
      tags: { flow: "player-Alice-custom" },
      exception: {
        values: [{ type: "Error", value: "boom" }],
      },
    };

    const sanitized = sanitizeBrainError(event);
    expect(sanitized.tags).toBeUndefined();
  });
});
