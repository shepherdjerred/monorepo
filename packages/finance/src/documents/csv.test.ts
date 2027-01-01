import { describe, expect, test } from "vitest";
import { parseCsvRows } from "./csv.ts";

describe("parseCsvRows", () => {
  test("keeps commas, quotes and line breaks inside quoted fields", () => {
    expect(
      parseCsvRows('\u{FEFF}a,b\r\n"1, 2","say ""hi"""\n\n"two\nlines",\n'),
    ).toEqual([
      ["a", "b"],
      ["1, 2", 'say "hi"'],
      ["two\nlines", ""],
    ]);
  });

  test("refuses a quoted field that never ends", () => {
    expect(() => parseCsvRows('a,"b')).toThrow("Unterminated quoted field");
  });
});
