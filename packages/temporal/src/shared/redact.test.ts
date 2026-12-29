import { describe, expect, test } from "vitest";
import { redactPayloadStrings, redactSecrets } from "./redact.ts";

describe("redactSecrets", () => {
  test("replaces every occurrence of every token", () => {
    const out = redactSecrets("alpha=ABCDEFGH; beta=12345678", [
      "ABCDEFGH",
      "12345678",
    ]);
    expect(out).toBe("alpha=***; beta=***");
  });

  test("skips tokens shorter than 8 chars", () => {
    const out = redactSecrets("short=abc; long=ABCDEFGH", ["abc", "ABCDEFGH"]);
    expect(out).toBe("short=abc; long=***");
  });

  test("skips undefined and empty entries", () => {
    const out = redactSecrets("token=ABCDEFGH", [undefined, "", "ABCDEFGH"]);
    expect(out).toBe("token=***");
  });

  test("returns input unchanged when no tokens match", () => {
    const out = redactSecrets("nothing to redact here", ["ZZZZZZZZ"]);
    expect(out).toBe("nothing to redact here");
  });

  test("handles repeated occurrences of the same token", () => {
    const out = redactSecrets("ABCDEFGH and ABCDEFGH again", ["ABCDEFGH"]);
    expect(out).toBe("*** and *** again");
  });
});

describe("redactPayloadStrings", () => {
  test("redacts secrets recursively across arrays and nested objects", () => {
    const secret = "sensitive-provider-token";
    const redacted = redactPayloadStrings(
      {
        headline: `Observed ${secret}`,
        checks: [
          {
            summary: `Command returned ${secret}`,
            nested: { detail: secret },
          },
        ],
      },
      (value) => value.replaceAll(secret, "***"),
    );

    expect(JSON.stringify(redacted)).not.toContain(secret);
    expect(redacted).toEqual({
      headline: "Observed ***",
      checks: [
        {
          summary: "Command returned ***",
          nested: { detail: "***" },
        },
      ],
    });
  });
});
