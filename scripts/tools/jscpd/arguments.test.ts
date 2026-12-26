import { describe, expect, test } from "vitest";
import { parseArguments, unownedBaselines } from "./arguments.ts";

const LANGUAGES = ["go", "java"];

describe("parseArguments", () => {
  test("checks by default and allows new clones only where named", () => {
    expect(parseArguments([], LANGUAGES)).toEqual({
      update: false,
      allowNewClones: new Set(),
    });
    expect(
      parseArguments(["--update", "--allow-new-clones=go"], LANGUAGES),
    ).toEqual({ update: true, allowNewClones: new Set(["go"]) });
  });

  test.each([
    [["--allow-new-clones=go"], "only applies to --update"],
    [["--update", "--allow-new-clones=cobol"], "must be one of go, java"],
    [["--update", "--allow-new-clones"], "unknown argument"],
    [["--updat"], "unknown argument"],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArguments(argv, LANGUAGES)).toThrow(message);
  });
});

test("a baseline no language owns fails", () => {
  expect(unownedBaselines(["a.json", "b.json"], ["a.json"])).toEqual([
    "FAIL: no configured language owns b.json; delete it",
  ]);
});
