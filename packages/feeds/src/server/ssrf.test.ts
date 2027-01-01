import { describe, expect, test } from "vitest";
import { redactUrlForDisplay, sanitizeErrorMessage } from "./ssrf.ts";

describe("redactUrlForDisplay and sanitizeErrorMessage", () => {
  test("redacts query params and credentials for user feeds while keeping code feeds intact", () => {
    const lwnUrl = "https://lwn.net/headlines/newrss?token=my_private_lwn_key";
    expect(redactUrlForDisplay(lwnUrl, "user")).toBe(
      "https://lwn.net/headlines/newrss?[REDACTED]",
    );
    expect(redactUrlForDisplay(lwnUrl, "code")).toBe(lwnUrl);

    const credUrl = "https://subscriber:pw123@example.com/private.xml?k=xyz";
    expect(redactUrlForDisplay(credUrl, "user")).toBe(
      "https://example.com/private.xml?[REDACTED]",
    );
    expect(
      redactUrlForDisplay("https://blog.example.com/rss.xml", "user"),
    ).toBe("https://blog.example.com/rss.xml");
  });

  test("strips raw query strings and full secret URLs from error messages", () => {
    const secretUrl =
      "https://lwn.net/headlines/newrss?key=super_secret_token_99";
    const leakedError = `Fetch failed for ${secretUrl} (query key=super_secret_token_99 rejected)`;
    const sanitized = sanitizeErrorMessage(leakedError, secretUrl);

    expect(sanitized).not.toContain("super_secret_token_99");
    expect(sanitized).toContain("https://lwn.net/headlines/newrss?[REDACTED]");
  });
});
