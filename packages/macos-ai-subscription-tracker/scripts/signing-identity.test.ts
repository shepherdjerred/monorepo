import { describe, expect, test } from "bun:test";
import {
  isDeveloperIdSignature,
  requireDeveloperId,
  selectSigningIdentity,
} from "./signing-identity.ts";

describe("selectSigningIdentity", () => {
  test("selects a Developer ID and rejects ambiguous choices", () => {
    const first =
      '  1) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Developer ID Application: Test"';
    const second =
      '  2) BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB "Developer ID Application: Other"';
    expect(selectSigningIdentity(undefined, first)).toBe("A".repeat(40));
    expect(() =>
      selectSigningIdentity(undefined, `${first}\n${second}`),
    ).toThrow("Multiple");
    expect(selectSigningIdentity(undefined, "0 valid identities found")).toBe(
      "-",
    );
  });
  test("honors explicit identity and rejects blank configuration", () => {
    expect(selectSigningIdentity("configured", "")).toBe("configured");
    expect(() => selectSigningIdentity(" ", "")).toThrow("cannot be empty");
  });
  test("collector rejects ad hoc and non-Developer-ID signatures", () => {
    expect(() => requireDeveloperId("-")).toThrow("Developer ID");
    expect(requireDeveloperId("identity")).toBe("identity");
    expect(
      isDeveloperIdSignature("Signature=adhoc\nTeamIdentifier=not set"),
    ).toBe(false);
    expect(
      isDeveloperIdSignature(
        "Authority=Developer ID Application: Example\nTeamIdentifier=TEAM",
      ),
    ).toBe(true);
  });
});
