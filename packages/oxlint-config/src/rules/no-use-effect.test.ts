import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noUseEffect } from "./no-use-effect.ts";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      ecmaFeatures: {
        jsx: true,
      },
      projectService: false,
    },
  },
});

const IMPORT = `import { useEffect, useLayoutEffect, useInsertionEffect } from "react";`;

ruleTester.run("no-use-effect", noUseEffect, {
  valid: [
    {
      code: `function Component() { return <div>Hello</div>; }`,
    },
    {
      code: `import { useMemo } from "react"; function Component() { const data = useMemo(() => compute(), [deps]); return <div>{data}</div>; }`,
    },
    {
      // A local function that happens to be named useEffect is not React's.
      code: `function useEffect(callback) { callback(); } function Component() { useEffect(() => {}); return <div />; }`,
    },
    {
      // Without an import from react, a bare call is not an effect.
      code: `function Component() { useEffect(() => {}, []); return <div />; }`,
    },
    {
      code: `import { useEffect } from "preact/hooks"; function Component() { useEffect(() => {}, []); return <div />; }`,
    },
    {
      code: `import React from "react"; function Component() { React.useMemo(() => 1, []); return <div />; }`,
    },
    {
      code: `import * as Other from "other"; function Component() { Other.useEffect(() => {}, []); return <div />; }`,
    },
    {
      code: `import type { useEffect } from "react"; function Component() { useEffect(() => {}, []); return <div />; }`,
    },
  ],
  invalid: [
    {
      code: `${IMPORT} function Component() { useEffect(() => { console.log("mount"); }, []); return <div />; }`,
      errors: [{ messageId: "useEffectOnMount", data: { hook: "useEffect" } }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { console.log("every render"); }); return <div />; }`,
      errors: [{ messageId: "useEffectWithoutDeps" }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { setFiltered(data.filter(x => x > 0)); }, [data]); return <div />; }`,
      errors: [{ messageId: "useEffectTransformData" }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { window.addEventListener("resize", handler); }, [handler]); return <div />; }`,
      errors: [{ messageId: "useEffectEventHandler" }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { setComment(""); }, [postId]); return <div />; }`,
      errors: [{ messageId: "useEffectStateSync" }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { const socket = io(); return () => { socket.disconnect(); }; }, []); return <div />; }`,
      errors: [{ messageId: "useEffectOnMount" }],
    },
    {
      code: `${IMPORT} function Component() { useEffect(() => { if (disabled) releaseAll(); }, [disabled, releaseAll]); return <div />; }`,
      errors: [{ messageId: "useEffectWithDeps" }],
    },
    {
      code: `${IMPORT} function Component() { useLayoutEffect(() => { measure(); }, [size]); return <div />; }`,
      errors: [
        { messageId: "useEffectWithDeps", data: { hook: "useLayoutEffect" } },
      ],
    },
    {
      code: `${IMPORT} function Component() { useInsertionEffect(() => { inject(); }); return <div />; }`,
      errors: [
        {
          messageId: "useEffectWithoutDeps",
          data: { hook: "useInsertionEffect" },
        },
      ],
    },
    {
      code: `import React from "react"; function Component() { React.useEffect(() => {}, []); return <div />; }`,
      errors: [{ messageId: "useEffectOnMount", data: { hook: "useEffect" } }],
    },
    {
      code: `import * as R from "react"; function Component() { R.useLayoutEffect(() => {}, []); return <div />; }`,
      errors: [
        { messageId: "useEffectOnMount", data: { hook: "useLayoutEffect" } },
      ],
    },
    {
      code: `import { useEffect as ue } from "react"; function Component() { ue(() => {}); return <div />; }`,
      errors: [
        { messageId: "useEffectWithoutDeps", data: { hook: "useEffect" } },
      ],
    },
    {
      code: `import React, { useEffect } from "react"; function Component() { useEffect(() => {}, [a]); React.useEffect(() => {}, [b]); return <div />; }`,
      errors: [
        { messageId: "useEffectWithDeps" },
        { messageId: "useEffectWithDeps" },
      ],
    },
  ],
});
