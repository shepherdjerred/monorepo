import { expect, test } from "vitest";
import { runScopedSignal } from "./run-signal.ts";

test("forwards a caller abort while the turn is attached", () => {
  const caller = new AbortController();
  const scoped = runScopedSignal(caller.signal);
  caller.abort(new Error("cancelled"));
  expect(scoped.signal.aborted).toBe(true);
  expect(scoped.signal.reason).toEqual(new Error("cancelled"));
});

test("starts aborted when the caller already aborted", () => {
  const caller = new AbortController();
  caller.abort();
  expect(runScopedSignal(caller.signal).signal.aborted).toBe(true);
});

test("ignores caller aborts after the turn detaches", () => {
  const caller = new AbortController();
  const scoped = runScopedSignal(caller.signal);
  scoped.detach();
  caller.abort();
  expect(scoped.signal.aborted).toBe(false);
});
