import { describe, expect, test } from "vitest";
import { humanizeLibraryFilename } from "#src/features/library/library-helpers.ts";

describe("humanizeLibraryFilename", () => {
  const dec27Iso = new Date(2026, 11, 27, 12, 0, 0).toISOString();
  const dec27Epoch = new Date(2026, 11, 27, 12, 0, 0).getTime();

  test("humanizes iMessage double-underscore UUID .HEIC attachments with and without date", () => {
    const raw = "82013023165__33DDD652-81AD-4B04-8106-94F2A1A2201C.HEIC";
    expect(humanizeLibraryFilename(raw, dec27Iso)).toEqual({
      title: "Photo · Dec 27",
      rawName: raw,
    });
    expect(humanizeLibraryFilename(raw)).toEqual({
      title: "Photo",
      rawName: raw,
    });
  });

  test("humanizes pure UUID .png filenames into Image titles", () => {
    const raw = "9a8b7c6d-1234-4abc-9def-0123456789ab.png";
    expect(humanizeLibraryFilename(raw, dec27Epoch)).toEqual({
      title: "Image · Dec 27",
      rawName: raw,
    });
    expect(humanizeLibraryFilename(raw, null)).toEqual({
      title: "Image",
      rawName: raw,
    });
  });

  test("humanizes camera-generated filenames like IMG_1234.JPG and PXL timestamps", () => {
    expect(humanizeLibraryFilename("IMG_1234.JPG", "2026-12-27")).toEqual({
      title: "Photo · Dec 27",
      rawName: "IMG_1234.JPG",
    });
    expect(
      humanizeLibraryFilename("PXL_20261227_143022123.jpg", dec27Iso),
    ).toEqual({
      title: "Photo · Dec 27",
      rawName: "PXL_20261227_143022123.jpg",
    });
    expect(humanizeLibraryFilename("VID_20261227_091500.mp4")).toEqual({
      title: "Video",
      rawName: "VID_20261227_091500.mp4",
    });
  });

  test("cleans underscores and dashes on meaningful readable filenames while preserving rawName", () => {
    expect(humanizeLibraryFilename("damped-oscillator.html", dec27Iso)).toEqual(
      {
        title: "Damped Oscillator.html",
        rawName: "damped-oscillator.html",
      },
    );
    expect(humanizeLibraryFilename("Tax_Return_2026.pdf", dec27Iso)).toEqual({
      title: "Tax Return 2026.pdf",
      rawName: "Tax_Return_2026.pdf",
    });
    expect(humanizeLibraryFilename("Document.pdf")).toEqual({
      title: "Document.pdf",
      rawName: "Document.pdf",
    });
  });

  test("ignores invalid timestamps and handles empty filenames gracefully", () => {
    const raw = "9a8b7c6d-1234-4abc-9def-0123456789ab.pdf";
    expect(humanizeLibraryFilename(raw, "not-a-date")).toEqual({
      title: "Document",
      rawName: raw,
    });
    expect(humanizeLibraryFilename("", dec27Iso)).toEqual({
      title: "Attachment · Dec 27",
      rawName: "",
    });
  });
});
