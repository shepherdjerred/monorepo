import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  GenerationBudget,
  TipBudgetExceededError,
  type TipModel,
  type TipModelRequest,
  type TipModelResult,
  meteredModel,
} from "#src/tips/model.ts";
import { GlossaryIdSchema } from "#src/tips/schema.ts";
import { CHARMED, CHARMED_ID } from "#src/tips/tips.fixture.ts";
import { createTipStore } from "#src/tips/store.ts";

function request(
  lookup?: TipModelRequest<string>["lookup"],
): TipModelRequest<string> {
  return {
    system: "s",
    prompt: "x".repeat(10_000),
    schema: z.string(),
    schemaName: "answer",
    maxOutputTokens: 1000,
    lookup,
  };
}

const noPages: NonNullable<TipModelRequest<string>["lookup"]> = () =>
  Promise.resolve({ text: "", pages: {} });

/** A request whose lookup tool sees every page at the given revision. */
function requestAtRevision(revision: number): TipModelRequest<string> {
  return request((title) =>
    Promise.resolve({ text: "", pages: { [title]: revision } }),
  );
}

function stubModel(lookedUp: Record<string, number>): {
  model: TipModel;
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    model: {
      name: "stub",
      pricing: { inputPerMTok: 1, outputPerMTok: 5 },
      generate: <T>(input: TipModelRequest<T>): Promise<TipModelResult<T>> => {
        calls += 1;
        return Promise.resolve({
          object: input.schema.parse("answer"),
          usage: {
            inputTokens: 10,
            outputTokens: 10,
            cachedInputTokens: 0,
            costUsd: 0.0001,
          },
          cached: false,
          toolCalls: 1,
          lookedUp,
        });
      },
    },
  };
}

describe("the budget reservation", () => {
  test("covers every step of the lookup tool loop, not only the first", async () => {
    const { model } = stubModel({});
    // One step could cost about $0.015; the eight-step loop can cost far more.
    const withoutTool = meteredModel({
      model,
      budget: new GenerationBudget(0.05),
    });
    await expect(withoutTool.generate(request())).resolves.toBeDefined();
    const withTool = meteredModel({
      model,
      budget: new GenerationBudget(0.05),
    });
    await expect(withTool.generate(request(noPages))).rejects.toBeInstanceOf(
      TipBudgetExceededError,
    );
  });
});

describe("the request cache with the lookup tool", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(`${tmpdir()}/tips-model-`);
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test("answers from the cache only while the looked-up pages are unchanged", async () => {
    const { model, calls } = stubModel({ Slow: 7 });
    const metered = meteredModel({
      model,
      budget: new GenerationBudget(5),
      cacheDirectory: directory,
    });
    await metered.generate(requestAtRevision(7));
    expect(calls()).toBe(1);
    const hit = await metered.generate(requestAtRevision(7));
    expect(hit.cached).toBe(true);
    expect(calls()).toBe(1);
    const edited = await metered.generate(requestAtRevision(8));
    expect(edited.cached).toBe(false);
    expect(calls()).toBe(2);
  });
});

describe("the tip store", () => {
  test("keeps an update made while the file's earlier snapshot is being written", async () => {
    const directory = await mkdtemp(`${tmpdir()}/tips-store-`);
    try {
      const { promise: gate, resolve: release } =
        Promise.withResolvers<boolean>();
      let formats = 0;
      const store = createTipStore({
        directory,
        format: async (_path, value) => {
          formats += 1;
          if (formats === 1) {
            await gate;
          }
          return JSON.stringify(value);
        },
      });
      await store.addGlossaryEntries([CHARMED]);
      const flushing = store.flush();
      await store.addGlossaryEntries([
        {
          ...CHARMED,
          id: GlossaryIdSchema.parse("dazed"),
          term: "Dazed",
          aliases: ["daze"],
        },
      ]);
      release(true);
      await flushing;
      await store.flush();
      const written: unknown = await Bun.file(
        `${directory}/glossary.json`,
      ).json();
      expect(JSON.stringify(written)).toContain(CHARMED_ID);
      expect(JSON.stringify(written)).toContain("dazed");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
