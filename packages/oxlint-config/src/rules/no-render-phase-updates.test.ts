import { RuleTester } from "@typescript-eslint/rule-tester";
import { afterAll, describe, it } from "vitest";
import { noRenderPhaseUpdates } from "./no-render-phase-updates.ts";

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      ecmaFeatures: { jsx: true },
      projectService: false,
    },
  },
});

const IMPORT = `import React, { forwardRef, memo, useCallback, useEffect, useMemo, useReducer, useState } from "react";`;

/** A component with one state value whose body is the given statements. */
function component(body: string): string {
  return `${IMPORT} function View({ value }) { const [x, setX] = useState(0); ${body} return <p>{x}</p>; }`;
}

const SET_STATE = { messageId: "setStateInRender" } as const;
const SCHEDULE = { messageId: "scheduleInRender" } as const;

ruleTester.run("no-render-phase-updates", noRenderPhaseUpdates, {
  valid: [
    {
      name: "event handlers",
      code: component(
        `const onClick = () => { setX(1); setTimeout(() => setX(2), 5); }; function onKey() { if (value) setX(3); }`,
      ),
    },
    {
      name: "inline event handler",
      code: `${IMPORT} function View() { const [x, setX] = useState(0); return <button onClick={() => setX(x + 1)} />; }`,
    },
    {
      name: "effects and their cleanup",
      code: component(
        `useEffect(() => { if (x !== value) setX(value); const id = setInterval(() => {}, 5); return () => { setX(0); }; }, [value]);`,
      ),
    },
    {
      name: "useCallback",
      code: component(
        `const reset = useCallback(() => { setX(0); queueMicrotask(() => {}); }, []);`,
      ),
    },
    {
      name: "a callback created inside useMemo or a state initialiser",
      code: component(
        `const api = useMemo(() => ({ reset: () => { setX(0); } }), []); const [run] = useState(() => () => { setX(1); });`,
      ),
    },
    {
      name: "a reducer",
      code: `${IMPORT} function View() { const [s, dispatch] = useReducer((state) => { queueMicrotask(() => {}); return state; }, 0); return s; }`,
    },
    {
      name: "a setter passed on without a call",
      code: component(`useThing(setX); const props = { onChange: setX };`),
    },
    {
      name: "a function that is neither a component nor a hook",
      code: `${IMPORT} function sync(setX) { setX(1); setTimeout(() => {}, 5); } const user = () => { queueMicrotask(() => {}); }; function used() { setInterval(() => {}, 5); }`,
    },
    {
      name: "module level scheduling",
      code: `queueMicrotask(() => {}); setTimeout(() => {}, 5);`,
    },
    {
      name: "a setter that does not come from React state",
      code: `${IMPORT} function View({ setX }) { if (value) setX(1); return null; }`,
    },
    {
      name: "a useState that is not React's",
      code: `import { useState } from "other"; function View() { const [x, setX] = useState(0); if (x) setX(0); return null; }`,
    },
    {
      name: "a shadowed setter",
      code: component(`{ const setX = (n) => n; setX(1); }`),
    },
    {
      name: "a shadowed or imported scheduler",
      code: `import { setTimeout } from "./clock"; function View({ queueMicrotask }) { setTimeout(1); queueMicrotask(2); return null; }`,
    },
    {
      name: "a scheduler method of another object",
      code: component(`clock.setTimeout(() => {}, 5);`),
    },
    {
      name: "a class method",
      code: `class Timer { start() { setTimeout(() => {}, 5); } }`,
    },
    {
      name: "an async function that is called at once",
      code: component(`void (async () => { await load(); setX(1); })();`),
    },
  ],
  invalid: [
    {
      name: "React's documented guarded form",
      code: component(`if (x !== value) { setX(value); }`),
      errors: [{ ...SET_STATE, data: { setter: "setX" } }],
    },
    {
      name: "every update in the guarded branch",
      code: `${IMPORT} function View({ value }) { const [prev, setPrev] = useState(value); const [y, setY] = useState(0); if (prev !== value) { setPrev(value); setY(0); } return y; }`,
      errors: [SET_STATE, SET_STATE],
    },
    {
      name: "unconditional, logical and ternary updates",
      code: component(`setX(1); value && setX(2); value ? setX(3) : null;`),
      errors: [SET_STATE, SET_STATE, SET_STATE],
    },
    {
      name: "after an early return and in a loop",
      code: component(
        `if (!value) return null; for (const v of value) setX(v);`,
      ),
      errors: [SET_STATE],
    },
    {
      name: "a custom hook",
      code: `${IMPORT} export function useThing(value) { const [x, setX] = useState(0); if (x !== value) setX(value); return x; }`,
      errors: [SET_STATE],
    },
    {
      name: "a setter renamed on destructuring",
      code: `${IMPORT} function View({ value }) { const [x, change] = useState(0); if (x !== value) change(value); return x; }`,
      errors: [{ ...SET_STATE, data: { setter: "change" } }],
    },
    {
      name: "a skipped state value",
      code: `${IMPORT} function View({ value }) { const [, bump] = useState(0); if (value) bump(1); return null; }`,
      errors: [SET_STATE],
    },
    {
      name: "a reducer's dispatch",
      code: `${IMPORT} function View({ c }) { const [s, dispatch] = useReducer(r, 0); if (c) dispatch({ type: "a" }); return s; }`,
      errors: [{ ...SET_STATE, data: { setter: "dispatch" } }],
    },
    {
      name: "aliased and namespace hooks",
      code: `import * as R from "react"; import { useState as state } from "react"; function View({ value }) { const [a, setA] = R.useState(0); const [b, setB] = state(0); if (value) { setA(1); setB(1); } return a + b; }`,
      errors: [SET_STATE, SET_STATE],
    },
    {
      name: "useMemo, state initialisers and an invoked function run in render",
      code: component(
        `useMemo(() => { setX(1); }, []); const [y] = useState(() => { setX(2); return 0; }); const [z] = useReducer(r, 0, () => { setX(3); return 0; }); (() => { setX(4); })();`,
      ),
      errors: [SET_STATE, SET_STATE, SET_STATE, SET_STATE],
    },
    {
      name: "arrow, function expression, memo and forwardRef components",
      code: `${IMPORT}
        const A = ({ v }) => { const [x, setX] = useState(0); if (v) setX(v); return x; };
        const B = function ({ v }) { const [x, setX] = useState(0); if (v) setX(v); return x; };
        const C = memo(({ v }) => { const [x, setX] = useState(0); if (v) setX(v); return x; });
        export default React.memo(forwardRef(({ v }, ref) => { const [x, setX] = useState(0); if (v) setX(v); return x; }));`,
      errors: [SET_STATE, SET_STATE, SET_STATE, SET_STATE],
    },
    {
      name: "scheduling in a hook",
      code: `function useX() { queueMicrotask(() => {}); }`,
      errors: [{ ...SCHEDULE, data: { scheduler: "queueMicrotask" } }],
    },
    {
      name: "every scheduler, bare or on the global object",
      code: component(
        `setTimeout(f, 1); if (value) setInterval(f, 1); window.requestAnimationFrame(f); globalThis.requestIdleCallback(f);`,
      ),
      errors: [SCHEDULE, SCHEDULE, SCHEDULE, SCHEDULE],
    },
    {
      name: "a scheduled update is one finding, for the scheduling",
      code: component(`if (value) queueMicrotask(() => setX(1));`),
      errors: [SCHEDULE],
    },
  ],
});
