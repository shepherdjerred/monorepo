import { describe, expect, test } from "vitest";
import {
  collect,
  compare,
  compareBaseline,
  counts,
  included,
  scanSource,
} from "./check-react-suspense.ts";

describe("Suspense source check", () => {
  test("finds named aliases, namespaces, createElement and all suspense hooks", () => {
    const source = `
      import React, { Suspense as Wait, lazy as later, createElement as el } from "react";
      import * as R from "react";
      import { useSuspenseQuery as q, useSuspenseQueries, useSuspenseInfiniteQuery } from "@tanstack/react-query";
      import * as Query from "@tanstack/react-query";
      const A = later(() => import("./a")); const B = R.lazy(() => import("./b"));
      const x = <Wait><R.Suspense /></Wait>;
      const y = React.createElement(React.Suspense, null); const z = el(Wait, null);
      q(); useSuspenseQueries(); useSuspenseInfiniteQuery(); Query.useSuspenseQuery();
    `;
    expect(
      scanSource("packages/demo/src/app.tsx", source).map(
        ({ kind, spelling }) => `${kind}:${spelling}`,
      ),
    ).toEqual([
      "lazy:later",
      "lazy:R.lazy",
      "suspense:Wait",
      "suspense:R.Suspense",
      "suspense:React.Suspense",
      "suspense:Wait",
      "query:q",
      "query:useSuspenseQueries",
      "query:useSuspenseInfiniteQuery",
      "query:Query.useSuspenseQuery",
    ]);
  });
  test("does not flag comments, strings, type imports or similarly named unrelated functions", () => {
    expect(
      scanSource(
        "packages/demo/a.tsx",
        `
      import type { Suspense } from "react";
      import { lazy } from "other";
      // <Suspense /> useSuspenseQuery()
      const message = "React.lazy"; lazy();
    `,
      ),
    ).toEqual([]);
  });
  test("ratchets exact counts in both directions", () => {
    expect(compare({ x: 2 }, { x: 1 })).toEqual([
      "x: found 2, baseline 1 (new violation)",
    ]);
    expect(compare({}, { x: 1 })).toEqual([
      "x: found 0, baseline 1 (prune baseline)",
    ]);
    expect(compare({ x: 1 }, { x: 1 })).toEqual([]);
    const before = counts(
      scanSource(
        "packages/demo/a.tsx",
        'import { lazy } from "react"; lazy(() => import("./a"));',
      ),
    );
    const after = counts(
      scanSource(
        "packages/demo/a.tsx",
        'import { lazy } from "react"; lazy(() => import("./b"));',
      ),
    );
    expect(compare(after, before)).toHaveLength(2);
    expect(compareBaseline({ x: 2, y: 1 }, { x: 1 })).toEqual([
      "x: baseline increased from 1 to 2",
      "y: baseline increased from 0 to 1",
    ]);
    expect(compareBaseline({}, { x: 1 })).toEqual([]);
  });
  test("limits scanning to authored package source", () => {
    expect(included("packages/demo/src/app.tsx")).toBe(true);
    for (const path of [
      "sandbox/app.tsx",
      "packages/demo/examples/app.tsx",
      "packages/demo/src/a.test.tsx",
      "packages/demo/generated/a.ts",
      "packages/demo/node_modules/a.ts",
    ])
      expect(included(path)).toBe(false);
  });
  test("repository matches the committed baseline", async () => {
    const root = new URL("../../..", import.meta.url).pathname;
    const baseline = await Bun.file(
      `${root}/scripts/checks/web/react-suspense-baseline.json`,
    ).json();
    expect(compare(counts(await collect(root)), baseline)).toEqual([]);
  }, 30_000);
});
