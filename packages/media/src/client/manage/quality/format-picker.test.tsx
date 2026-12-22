import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { qualityGuideFormatCatalog } from "#domain/quality-guide/format-catalog.ts";
import {
  filterGuideFormats,
  resolveFormatDisplay,
} from "./format-picker-model.ts";
import { FormatOverridePicker } from "./format-picker.tsx";

const movieFormats = qualityGuideFormatCatalog().movie;

describe("TRaSH custom format override picker", () => {
  it("filters formats by human name and category while excluding chosen IDs", () => {
    const hdr = filterGuideFormats(movieFormats, "HDR", new Set());
    expect(hdr.length).toBeGreaterThan(0);
    expect(hdr.some((entry) => entry.name === "HDR")).toBe(true);

    const first = hdr[0];
    if (first === undefined)
      throw new Error("Expected at least one HDR format");
    const excluded = filterGuideFormats(
      movieFormats,
      "HDR",
      new Set([first.trashId]),
    );
    expect(excluded.some((entry) => entry.trashId === first.trashId)).toBe(
      false,
    );

    const remux = filterGuideFormats(movieFormats, "remux", new Set());
    expect(remux.length).toBeGreaterThan(0);
  });

  it("resolves human names for known TRaSH formats and falls back to short ID for unknown custom IDs", () => {
    const hdr = movieFormats.find((entry) => entry.name === "HDR");
    if (hdr === undefined) throw new Error("Expected HDR format in catalog");
    expect(resolveFormatDisplay(hdr.trashId, movieFormats)).toEqual({
      name: "HDR",
      category: hdr.category,
      defaultScore: hdr.defaultScore,
    });

    const unknownId = "deadbeef".repeat(4);
    expect(resolveFormatDisplay(unknownId, movieFormats)).toEqual({
      name: "deadbeef…",
      category: null,
      defaultScore: null,
    });
  });

  it("renders human names, category badges, and searchable combobox without raw 32-char hex IDs", () => {
    const hdr = movieFormats.find((entry) => entry.name === "HDR");
    const atmos = movieFormats.find((entry) => entry.name === "DD+ ATMOS");
    if (hdr === undefined || atmos === undefined) {
      throw new Error("Expected HDR and DD+ ATMOS in catalog");
    }
    const unknownId = "deadbeef".repeat(4);
    const html = renderToStaticMarkup(
      <FormatOverridePicker
        formats={movieFormats}
        rows={[
          { id: "r1", key: hdr.trashId, score: "600" },
          { id: "r2", key: atmos.trashId, score: "250" },
          {
            id: "r3",
            key: unknownId,
            score: "-500",
          },
        ]}
        onChange={() => {
          /* noop */
        }}
      />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain("HDR");
    expect(html).toContain("DD+ ATMOS");
    expect(html).toContain("deadbeef…");
    expect(html).toContain("Custom ID");
    expect(html).not.toContain(hdr.trashId);
    expect(html).not.toContain(atmos.trashId);
    expect(html).not.toContain(unknownId);
  });
});
