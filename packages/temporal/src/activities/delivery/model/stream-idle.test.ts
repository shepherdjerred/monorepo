import { describe, expect, test } from "vitest";
import {
  artifact,
  barrierHeldRecorder,
  detail,
  recipe,
  stageRecorder,
  timestamp,
} from "#lib/delivery/model/testing.ts";
import {
  STREAMBOT_BUSY_URL,
  formatMinutes,
  readStreambotBusy,
  runStreamIdleStep,
  type BusyReading,
} from "./stream-idle.ts";

const KEY = "step-stream-idle";
const HOLD_LIMIT = 180;
const chart = artifact({
  id: "chart/media",
  component: "chart:media",
  kind: "chart",
  uri: "https://chartmuseum.tailnet-1a49.ts.net/charts/media-1.0.0.tgz",
  version: "1.0.0",
  character: "c",
});
const started = Date.parse(timestamp);
const minutes = (count: number) => started + count * 60_000;

function current(stages: { key: string; status: "running" }[] = []) {
  return detail(
    recipe(
      { repoURL: "https://chartmuseum.tailnet-1a49.ts.net", chart: "media" },
      "chart:media",
    ),
    chart,
    stages,
  );
}
const running = () => current([{ key: KEY, status: "running" }]);

/** Runs the gate against one `/busy` reading at a moment after the stage started. */
async function gate(
  reading: BusyReading,
  options: {
    at?: number;
    detail?: ReturnType<typeof current>;
    barrierHeld?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const result = await runStreamIdleStep(
    options.detail ?? running(),
    KEY,
    HOLD_LIMIT,
    {
      record:
        options.barrierHeld === true
          ? barrierHeldRecorder(calls)
          : stageRecorder(calls),
      busy: async () => {
        calls.push("busy");
        return reading;
      },
      now: () => options.at ?? minutes(0),
    },
  );
  return { result, calls };
}

describe("stream-idle gate", () => {
  test("waits while rooms stream, naming how long it has held", async () => {
    expect(
      await gate({ kind: "answered", active: 2 }, { at: minutes(42) }),
    ).toEqual({
      result: { waiting: true },
      calls: [
        "busy",
        `record ${KEY} running | ${KEY}: waiting for 2 active stream(s) to finish (held 42m of 3h)`,
      ],
    });
  });

  test("records its start on the first tick before reading", async () => {
    expect(
      await gate({ kind: "answered", active: 1 }, { detail: current() }),
    ).toEqual({
      result: { waiting: true },
      calls: [
        `record ${KEY} running`,
        "busy",
        `record ${KEY} running | ${KEY}: waiting for 1 active stream(s) to finish (held 0m of 3h)`,
      ],
    });
  });

  test("proceeds once no room is streaming", async () => {
    expect(await gate({ kind: "answered", active: 0 })).toEqual({
      result: { waiting: false },
      calls: [
        "busy",
        `record ${KEY} succeeded | ${KEY}: idle | {"adapter":"stream-idle","streambot":"serving","active":0}`,
      ],
    });
  });

  test("an absent Service or no ready Pod is idle", async () => {
    expect(
      await gate({ kind: "absent", reason: "no Streambot Pod is ready" }),
    ).toEqual({
      result: { waiting: false },
      calls: [
        "busy",
        `record ${KEY} succeeded | ${KEY}: idle: no Streambot Pod is ready | {"adapter":"stream-idle","streambot":"absent","reason":"no Streambot Pod is ready","active":0}`,
      ],
    });
  });

  test("an unanswered read keeps waiting within the hold", async () => {
    expect(
      await gate(
        {
          kind: "unanswered",
          reason: "Streambot answered /busy with HTTP 503",
        },
        { at: minutes(90) },
      ),
    ).toEqual({
      result: { waiting: true },
      calls: [
        "busy",
        `record ${KEY} running | ${KEY}: Streambot answered /busy with HTTP 503 (held 1h30m of 3h)`,
      ],
    });
  });

  test("proceeds after the hold limit; sessions resume after the restart", async () => {
    expect(
      await gate({ kind: "answered", active: 1 }, { at: minutes(179) }),
    ).toMatchObject({ result: { waiting: true } });
    expect(
      await gate({ kind: "answered", active: 1 }, { at: minutes(180) }),
    ).toEqual({
      result: { waiting: false },
      calls: [
        "busy",
        `record ${KEY} succeeded | ${KEY}: proceeding after 3h cap; sessions resume | {"adapter":"stream-idle","streambot":"capped","active":1,"heldMinutes":180,"holdLimitMinutes":180}`,
      ],
    });
    expect(
      await gate(
        { kind: "unanswered", reason: "Streambot did not answer /busy" },
        { at: minutes(200) },
      ),
    ).toMatchObject({ result: { waiting: false } });
  });

  test("an idle or capped gate keeps waiting while a self-hosted release holds the dispatch barrier (D8)", async () => {
    const held = {
      result: { waiting: true },
      calls: [
        "busy",
        `record ${KEY} running | ${KEY}: clear; held while a self-hosted release holds the dispatch barrier`,
      ],
    };
    expect(
      await gate({ kind: "answered", active: 0 }, { barrierHeld: true }),
    ).toEqual(held);
    expect(
      await gate(
        { kind: "answered", active: 1 },
        { at: minutes(200), barrierHeld: true },
      ),
    ).toEqual(held);
  });

  test("a running stage with no recorded start breaks the contract", async () => {
    const held = running();
    const [stage] = held.stages;
    if (stage === undefined) throw new Error("Expected the gate stage");
    await expect(
      gate(
        { kind: "answered", active: 0 },
        { detail: { ...held, stages: [{ ...stage, startedAt: null }] } },
      ),
    ).rejects.toThrow(`Stage ${KEY} is running without a recorded start`);
  });
});

const coded = (code: string) =>
  Object.assign(new TypeError(`fetch failed: ${code}`), { code });
const answer = (response: Response | Error) => {
  const urls: string[] = [];
  const read = readStreambotBusy(async (url) => {
    urls.push(url);
    if (response instanceof Error) throw response;
    return response;
  });
  return { read, urls };
};

describe("readStreambotBusy", () => {
  test("reads the active room count from the metrics Service", async () => {
    const { read, urls } = answer(Response.json({ active: 3 }));
    expect(await read).toEqual({ kind: "answered", active: 3 });
    expect(urls).toEqual([STREAMBOT_BUSY_URL]);
  });

  test("an unresolvable Service or refused connection is absent", async () => {
    expect(await answer(coded("ENOTFOUND")).read).toEqual({
      kind: "absent",
      reason: "the streambot-metrics Service is absent",
    });
    for (const code of ["ECONNREFUSED", "ConnectionRefused"])
      expect(await answer(coded(code)).read).toEqual({
        kind: "absent",
        reason: "no Streambot Pod is ready",
      });
  });

  test("a timeout or error status proves nothing", async () => {
    expect(
      await answer(new DOMException("timed out", "TimeoutError")).read,
    ).toEqual({
      kind: "unanswered",
      reason: "Streambot did not answer /busy (timed out)",
    });
    expect(
      await answer(new Response("not found\n", { status: 404 })).read,
    ).toEqual({
      kind: "unanswered",
      reason: "Streambot answered /busy with HTTP 404",
    });
  });

  test("a 200 that is not { active } fails loudly", async () => {
    await expect(answer(Response.json({ active: -1 })).read).rejects.toThrow(
      "Streambot answered /busy with an unknown body",
    );
    await expect(
      answer(Response.json({ active: 1, rooms: [] })).read,
    ).rejects.toThrow("Streambot answered /busy with an unknown body");
    await expect(
      answer(new Response("not json", { status: 200 })).read,
    ).rejects.toThrow(
      "Streambot answered /busy with an unknown body: not json",
    );
  });
});

test("formats hold durations", () => {
  expect([0, 45, 60, 90, 180].map((count) => formatMinutes(count))).toEqual([
    "0m",
    "45m",
    "1h",
    "1h30m",
    "3h",
  ]);
});
