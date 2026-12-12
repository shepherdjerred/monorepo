import { describe, expect, it } from "vitest";
import { presentedWriteTokenAccepted } from "./write-token.ts";

const STORED_WRITE_TOKEN = "sjw_storedtoken";

describe("presentedWriteTokenAccepted", () => {
  it("accepts the stored write token", () => {
    expect(
      presentedWriteTokenAccepted([STORED_WRITE_TOKEN], STORED_WRITE_TOKEN),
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
