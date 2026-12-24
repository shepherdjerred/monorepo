import { afterEach, describe, expect, test } from "vitest";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";

afterEach(() => {
  document.body.replaceChildren();
});

describe("BlueMap marker styles", () => {
  test.each(["bm-marker-html", "bm-marker-html storm-grave"])(
    "shades a POI icon in .%s without a filter",
    (markerClass) => {
      const marker = document.createElement("div");
      marker.className = markerClass;
      const icon = document.createElement("img");
      icon.className = "bm-marker-poi-icon";
      marker.append(icon);
      document.body.append(marker);

      // Safari leaves clipped copies of filtered markers behind as they move.
      const style = getComputedStyle(icon);
      expect(style.filter).toBe("none");
      expect(style.backgroundImage).toContain("radial-gradient");
    },
  );
});
