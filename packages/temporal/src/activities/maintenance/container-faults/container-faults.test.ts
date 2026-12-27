import { beforeEach, expect, test, vi } from "vitest";
import type { ContainerFault } from "@shepherdjerred/ops-clients/kubernetes-container-faults.ts";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/bun", () => ({
  captureException,
  flush: () => Promise.resolve(true),
}));
import { reportContainerFaultsOnce } from "./container-faults.ts";

beforeEach(() => captureException.mockReset());

const NOW = new Date("2026-12-26T01:30:00Z");
const OOM: ContainerFault = {
  podUid: "uid-1",
  namespace: "media",
  pod: "media-1",
  container: "media",
  image: "docker.io/shepherdjerred/media:1",
  restarts: 3,
  reason: "OOMKilled",
  message: undefined,
  exitCode: 137,
  finishedAt: "2026-12-26T01:20:00Z",
};

const poll = (...faults: ContainerFault[]) =>
  reportContainerFaultsOnce(
    { listContainerFaults: () => Promise.resolve(faults) },
    NOW,
  );

test("an out-of-memory kill names the container", async () => {
  expect(await poll(OOM)).toEqual({ reported: 1 });
  const [error, hint] = captureException.mock.calls[0] ?? [];
  expect(String(error)).toBe("ContainerFault: media/media ran out of memory");
  expect(hint).toMatchObject({
    captureContext: {
      tags: { pod: "media-1", exitCode: 137, restarts: 3 },
      fingerprint: ["container-fault", "media", "media", "OOMKilled"],
    },
  });
});

test("one kill keeps its event ID, the next kill gets another", async () => {
  await poll(OOM);
  await poll(OOM, { ...OOM, finishedAt: "2026-12-26T01:25:00Z" });
  const ids = captureException.mock.calls.map(([, hint]) => hint.event_id);
  expect(ids).toHaveLength(3);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[0]);
});

test("a stuck container is reported without an end time", async () => {
  await poll({
    ...OOM,
    reason: "ImagePullBackOff",
    message: "manifest unknown",
    finishedAt: undefined,
  });
  expect(String(captureException.mock.calls[0]?.[0])).toBe(
    "ContainerFault: media/media is stuck: ImagePullBackOff\nmanifest unknown",
  );
});

test("upstream software, CI images and old kills are left out", async () => {
  expect(
    await poll(
      { ...OOM, image: "docker.io/grafana/loki:3" },
      { ...OOM, image: "docker.io/shepherdjerred/ci-base:1" },
      { ...OOM, finishedAt: "2026-12-26T00:00:00Z" },
    ),
  ).toEqual({ reported: 0 });
  expect(captureException).not.toHaveBeenCalled();
});
