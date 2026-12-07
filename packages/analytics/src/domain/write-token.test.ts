import { describe, expect, it } from "vitest";
import {
  LEGACY_POSTHOG_WRITE_TOKEN,
  presentedWriteTokenAccepted,
} from "./write-token.ts";

const STORED_WRITE_TOKEN = "sjw_storedtoken";

describe("presentedWriteTokenAccepted", () => {
  it("accepts the stored write token and the legacy public token", () => {
    expect(
      presentedWriteTokenAccepted([STORED_WRITE_TOKEN], STORED_WRITE_TOKEN),
    ).toBe(true);
    expect(
      presentedWriteTokenAccepted(
        [STORED_WRITE_TOKEN],
        LEGACY_POSTHOG_WRITE_TOKEN,
      ),
    ).toBe(true);
  });

  it("rejects a blank or unknown token", () => {
    expect(presentedWriteTokenAccepted([STORED_WRITE_TOKEN], "   ")).toBe(
      false,
    );
    expect(
      presentedWriteTokenAccepted([STORED_WRITE_TOKEN], "sjw_someoneelse"),
    ).toBe(false);
    expect(presentedWriteTokenAccepted([], "sjw_someoneelse")).toBe(false);
  });
});
