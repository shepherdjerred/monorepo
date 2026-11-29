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
      "import:Suspense",
      "import:lazy",
      "import:useSuspenseQuery",
      "import:useSuspenseQueries",
      "import:useSuspenseInfiniteQuery",
      "namespace:R.lazy",
      "namespace:R.Suspense",
      "namespace:React.Suspense",
      "namespace:Query.useSuspenseQuery",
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
  test("reports app-owned re-exports, promise readers and router options", () => {
    const source = `
      export { Suspense as Boundary } from "react";
      import * as React from "react";
      import { Await } from "react-router";
      const read = React["use"];
      const R = React;
      const more = R.Suspense;
      const { lazy: load } = await import("react");
      const router = { defaultPendingComponent: Loading, wrapInSuspense: true };
      const route = { wrapInSuspense: false };
    `;
    expect(
      scanSource("packages/demo/a.tsx", source).map(({ kind }) => kind),
    ).toEqual([
      "re-export",
      "import",
      "namespace",
      "namespace",
      "namespace",
      "router",
      "router",
    ]);
  });
  test("checks authored Astro script and MDX imports while skipping fenced examples", () => {
    const astro = `---\nimport { Suspense } from "react";\n---\n<script>import { lazy } from "react";</script>`;
    const mdx =
      'import { Await } from "react-router";\n\n```tsx\nimport { Suspense } from "react";\n```';
    expect(scanSource("packages/demo/a.astro", astro)).toHaveLength(2);
    expect(scanSource("packages/demo/a.mdx", mdx)).toHaveLength(1);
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
        'import { lazy as load } from "react"; load(() => import("./b"));',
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
