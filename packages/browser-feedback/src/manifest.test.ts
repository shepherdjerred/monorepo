import { describe, expect, test } from "vitest";
import { buildManifest } from "./manifest.ts";

describe("MV3 manifest", () => {
  test("keeps host_permissions narrow for Chrome Web Store review and wires MAIN/ISOLATED hooks", () => {
    const manifest = buildManifest("0.1.0");
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).not.toContain("<all_urls>");
    expect(manifest.host_permissions).not.toContain("https://*/*");
    expect(manifest.host_permissions).toContain(
      "https://tracker.tailnet-1a49.ts.net/*",
    );
    expect(manifest.host_permissions).toContain("https://ts-mc.net/*");
    expect(manifest.content_scripts.map((cs) => cs.world)).toEqual([
      "MAIN",
      "ISOLATED",
    ]);
    expect(manifest.content_security_policy.extension_pages).toBe(
      "script-src 'self'; object-src 'self';",
    );
  });
});
