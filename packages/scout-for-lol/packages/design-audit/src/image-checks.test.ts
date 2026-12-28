import { afterEach, expect, test, vi } from "vitest";
import { pendingImageSources } from "./image-checks.ts";

class AuditImage {
  loading = "lazy";
  naturalWidth = 0;
  src = "ability.png";
  island = false;

  getAttribute(name: string) {
    return name === "src" ? this.src : null;
  }

  closest(selector: string) {
    return selector === "astro-island" && this.island ? this : null;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a late lazy image is requested and stays pending until it has a size", () => {
  vi.stubGlobal("HTMLImageElement", AuditImage);
  const image = new AuditImage();
  expect(pendingImageSources([image])).toEqual(["ability.png"]);
  expect(image.loading).toBe("eager");
  expect(pendingImageSources([image])).toEqual(["ability.png"]);
  image.naturalWidth = 64;
  expect(pendingImageSources([image])).toEqual([]);
});

test("a broken island image fails the check without changing hydration attributes", () => {
  vi.stubGlobal("HTMLImageElement", AuditImage);
  const image = new AuditImage();
  image.island = true;
  expect(pendingImageSources([image])).toEqual(["ability.png"]);
  expect(image.loading).toBe("lazy");
});
