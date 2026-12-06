import { describe, expect, it } from "vitest";
import { homelabAuditActivities } from "./homelab-audit.ts";

describe("homelabAuditActivities", () => {
  it("exposes the synthesis activity the workflow proxies", () => {
    expect(typeof homelabAuditActivities.synthesizeHomelabAuditEvidence).toBe(
      "function",
    );
  });
});
