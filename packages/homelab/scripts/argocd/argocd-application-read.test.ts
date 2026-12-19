import { expect, test } from "vitest";

import {
  ArgoReadError,
  isTransientArgoRead,
  POLLED_READ_RETRY_MS,
  readWithinDeadline,
} from "./argocd-application-read.ts";
import type { PolledReadClock } from "./argocd-application-read.ts";

function fakeClock(): PolledReadClock & { readonly slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    sleep: (milliseconds) => {
      slept.push(milliseconds);
      now += milliseconds;
      return Promise.resolve();
    },
  };
}

function answers(
  ...results: readonly (Error | string)[]
): () => Promise<string> {
  let call = 0;
  return () => {
    const result = results[call];
    call += 1;
    if (result === undefined) throw new Error("read called too often");
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(result);
  };
}

test("classifies transport failures and 5xx as transient, 4xx as definitive", () => {
  expect(isTransientArgoRead(new ArgoReadError("no answer", undefined))).toBe(
    true,
  );
  expect(isTransientArgoRead(new ArgoReadError("tunnel", 530))).toBe(true);
  expect(isTransientArgoRead(new ArgoReadError("proxy", 502))).toBe(true);
  expect(isTransientArgoRead(new ArgoReadError("rbac", 403))).toBe(false);
  expect(isTransientArgoRead(new ArgoReadError("gone", 404))).toBe(false);
  expect(isTransientArgoRead(new Error("HTTP 502"))).toBe(false);
});

test("reads through a tunnel reconfiguration inside the wait", async () => {
  const clock = fakeClock();
  const read = answers(
    new ArgoReadError("tunnel", 502),
    new ArgoReadError("tunnel", 530),
    "application",
  );
  await expect(readWithinDeadline(read, 60_000, clock)).resolves.toBe(
    "application",
  );
  expect(clock.slept).toEqual([POLLED_READ_RETRY_MS, POLLED_READ_RETRY_MS]);
});

test("fails at once on a definitive answer", async () => {
  const clock = fakeClock();
  const forbidden = new ArgoReadError("rbac", 403);
  await expect(
    readWithinDeadline(answers(forbidden), 60_000, clock),
  ).rejects.toBe(forbidden);
  expect(clock.slept).toEqual([]);
});

test("fails at once on an error that is not an ArgoCD read", async () => {
  const clock = fakeClock();
  const invariant = new Error("Active operation changed");
  await expect(
    readWithinDeadline(answers(invariant), 60_000, clock),
  ).rejects.toBe(invariant);
});

test("throws the last transient failure once the deadline passes", async () => {
  const clock = fakeClock();
  const last = new ArgoReadError("still down", 502);
  const read = answers(new ArgoReadError("down", 502), last);
  await expect(readWithinDeadline(read, 1500, clock)).rejects.toBe(last);
  expect(clock.slept).toEqual([1500]);
});
