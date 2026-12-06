import { describe, expect, test, vi } from "vitest";
import { createReportAiProgressBuffer } from "#src/reports/ai/progress-buffer.ts";

function makeFakeDatabase() {
  const update = vi.fn(async () => ({}));
  return {
    update,
    database: {
      scoutInteractiveRun: { update },
    },
  };
}

describe("createReportAiProgressBuffer", () => {
  test("buffers draft_delta and trace events in memory with zero DB writes until flush", async () => {
    const { update, database } = makeFakeDatabase();
    const buffer = createReportAiProgressBuffer(
      "00000000-0000-4000-8000-000000000001",
      database,
    );

    buffer.record({ type: "step_started", message: "Starting step." });
    buffer.record({ type: "draft_delta", text: "SELECT " });
    buffer.record({ type: "draft_delta", text: "player " });
    buffer.record({ type: "draft_delta", text: "FROM matches" });

    expect(update).not.toHaveBeenCalled();
    expect(buffer.partialLength()).toBe("SELECT player FROM matches".length);
    expect(buffer.eventCount()).toBe(4);

    await buffer.flush();

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "00000000-0000-4000-8000-000000000001" },
      data: {
        partialOutput: "SELECT player FROM matches",
        trace: JSON.stringify([
          { type: "step_started", message: "Starting step." },
          { type: "draft_delta", text: "SELECT " },
          { type: "draft_delta", text: "player " },
          { type: "draft_delta", text: "FROM matches" },
        ]),
      },
    });
  });

  test("skips DB write when flushing with no new events", async () => {
    const { update, database } = makeFakeDatabase();
    const buffer = createReportAiProgressBuffer(
      "00000000-0000-4000-8000-000000000002",
      database,
    );

    await buffer.flush();
    expect(update).not.toHaveBeenCalled();

    buffer.record({ type: "step_started", message: "Step 1" });
    await buffer.flush();
    await buffer.flush();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: "00000000-0000-4000-8000-000000000002" },
      data: {
        partialOutput: null,
        trace: JSON.stringify([{ type: "step_started", message: "Step 1" }]),
      },
    });
  });

  test("serializes concurrent flushes and persists events recorded mid-flush", async () => {
    const gate = Promise.withResolvers<null>();
    const writes: { partialOutput: string | null }[] = [];
    const update = vi.fn(
      async (args: { data: { partialOutput: string | null } }) => {
        writes.push({ partialOutput: args.data.partialOutput });
        if (writes.length === 1) {
          await gate.promise;
        }
        return {};
      },
    );
    const buffer = createReportAiProgressBuffer(
      "00000000-0000-4000-8000-000000000003",
      { scoutInteractiveRun: { update } },
    );

    buffer.record({ type: "draft_delta", text: "first" });
    const firstFlush = buffer.flush();
    buffer.record({ type: "draft_delta", text: "-second" });
    const secondFlush = buffer.flush();

    gate.resolve(null);
    await Promise.all([firstFlush, secondFlush]);

    expect(writes).toEqual([
      { partialOutput: "first" },
      { partialOutput: "first-second" },
    ]);
  });

  test("retains dirty state if a flush fails so a retry writes buffered events", async () => {
    let attempts = 0;
    const update = vi.fn(async () => {
      attempts++;
      if (attempts === 1) {
        throw new Error("transient db error");
      }
      return {};
    });
    const buffer = createReportAiProgressBuffer(
      "00000000-0000-4000-8000-000000000004",
      { scoutInteractiveRun: { update } },
    );

    buffer.record({ type: "draft_delta", text: "SELECT 1" });
    await expect(buffer.flush()).rejects.toThrow("transient db error");

    await buffer.flush();
    expect(update).toHaveBeenCalledTimes(2);
  });
});
