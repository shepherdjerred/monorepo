import { describe, expect, test } from "vitest";
import { parseCookies } from "#src/trpc/auth-web-helpers.ts";

describe("parseCookies", () => {
  test("decodes names and values, keeping any later equals signs", () => {
    expect([...parseCookies("a=1; b=x%20y;; flag; c=p=q")]).toEqual([
      ["a", "1"],
      ["b", "x y"],
      ["c", "p=q"],
    ]);
    expect(parseCookies(null).size).toBe(0);
  });

  test("skips a malformed cookie and keeps the rest", () => {
    expect([...parseCookies("bad=%E0%A4%A; session=ok")]).toEqual([
      ["session", "ok"],
    ]);
  });
});
