import { describe, expect, test } from "vitest";
import fixture from "./manifest.fixture.json" with { type: "json" };
import { ManifestSchema } from "./index.ts";

describe("shared manifest publication contract", () => {
  test("accepts commentaries without upstream champion metadata", () => {
    const commentary = fixture.commentaries[0];
    if (commentary === undefined) throw new Error("Fixture needs a commentary");

    const result = ManifestSchema.parse({
      ...fixture,
      commentaries: [
        { ...commentary, yourChampion: "", theirChampion: "" },
        ...fixture.commentaries.slice(1),
      ],
    });

    expect(result.commentaries[0]?.yourChampion).toBe("");
    expect(result.commentaries[0]?.theirChampion).toBe("");
  });

  test.each(["videos", "commentaries", "courses"] as const)(
    "rejects an empty %s section before publication",
    (section) => {
      expect(
        ManifestSchema.safeParse({ ...fixture, [section]: [] }).success,
      ).toBe(false);
    },
  );
});
