import { expect, test } from "vitest";
import { checkClientCss } from "./check-client-css.ts";

const good = {
  fileName: "style-hash.css",
  source: "@layer reset{body{margin:0}}",
};

test("accepts compiled styles in text or byte form and ignores source maps", () => {
  expect(() =>
    checkClientCss([
      good,
      { fileName: "other.css", source: new TextEncoder().encode(good.source) },
      { fileName: "style-hash.css.map", source: "light-dark(red,blue)" },
    ]),
  ).not.toThrow();
});

test("requires an emitted stylesheet", () => {
  expect(() =>
    checkClientCss([{ fileName: "style.css.map", source: good.source }]),
  ).toThrow("no client stylesheet");
});

test.each([
  ["/* @layer reset */ @layer components{}" + good.source, "layer components"],
  ["@layer reset-later{}", "layer reset-later"],
  ["body{}", "(missing)"],
  [good.source + "a{color:light-dark(red,blue)}", "light-dark"],
  [good.source + "a{background:url(https://example.com/)}", "external URL"],
])("rejects invalid output in any sheet (%s)", (source, reason) => {
  expect(() => checkClientCss([good, { fileName: "b.css", source }])).toThrow(
    reason,
  );
});
