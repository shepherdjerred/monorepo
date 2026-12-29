import path from "node:path";
import { describe, expect, it } from "vitest";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createHaCustomComponentsInitContainer } from "./ha-custom-components.ts";

const IMAGE_DIR = path.resolve(
  import.meta.dir,
  "../../../../../images/ha-custom-components",
);

describe("ha-custom-components offline init container", () => {
  it("uses the pre-baked first-party image with readOnlyRootFilesystem and zero runtime installs", () => {
    const container = createHaCustomComponentsInitContainer();
    expect(container.name).toBe("sync-ha-custom-components");
    expect(container.image).toBe(firstPartyImageRecipe("ha-custom-components"));
    expect(container.securityContext?.readOnlyRootFilesystem).toBe(true);
    expect(container.securityContext?.privileged).toBe(false);
    expect(container.securityContext?.allowPrivilegeEscalation).toBe(false);
    expect(container.command).toBeUndefined();
    expect(container.args).toBeUndefined();
  });

  it("verifies SHA-256 checksums before extracting archives in build.sh", async () => {
    const script = await Bun.file(path.join(IMAGE_DIR, "build.sh")).text();
    expect(script).toContain("https://codeload.github.com/${repo}/tar.gz/");
    expect(script).toContain("curl -fSL --connect-timeout 15");
    expect(script).toContain("--retry-all-errors --retry-delay 2");

    const downloadIndex = script.indexOf("curl -fSL");
    const checksumIndex = script.indexOf("sha256sum -c -");
    const extractionIndex = script.indexOf("tar -xz");
    expect(downloadIndex).toBeGreaterThan(-1);
    expect(checksumIndex).toBeGreaterThan(downloadIndex);
    expect(extractionIndex).toBeGreaterThan(checksumIndex);
  });
});
