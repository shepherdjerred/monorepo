import { describe, expect, test, vi } from "vitest";
import { pipelineNotes } from "./commit-pipeline-notes.ts";

function fakeDatabase(
  rows: readonly {
    key: string;
    payload: { number: number; author: string; message: string };
  }[],
) {
  const findMany = vi.fn(() => Promise.resolve(rows));
  return { database: { integrationSnapshot: { findMany } }, findMany };
}

describe("pipelineNotes", () => {
  test("queries IntegrationSnapshot by exact (source, key) primary key without endsWith", async () => {
    const { database, findMany } = fakeDatabase([
      {
        key: "1/42",
        payload: {
          number: 42,
          author: " octocat ",
          message: "feat(flags): cache documents\n\nBody.",
        },
      },
      {
        key: "2/42",
        payload: {
          number: 42,
          author: "other-repo",
          message: "chore: different repo same number",
        },
      },
    ]);

    const notes = await pipelineNotes(
      database,
      [
        { sourceRevision: "aaa", repositoryId: 1, pipelineNumber: 42 },
        { sourceRevision: "bbb", repositoryId: 2, pipelineNumber: 42 },
        { sourceRevision: "ccc", repositoryId: null, pipelineNumber: 42 },
        { sourceRevision: "ddd", repositoryId: 1, pipelineNumber: null },
      ],
      new Map(),
    );

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        source: "woodpecker",
        key: { in: ["1/42", "2/42"] },
      },
    });
    expect(notes.get("aaa")).toEqual({
      number: 42,
      title: "feat(flags): cache documents",
      author: "octocat",
    });
    expect(notes.get("bbb")).toEqual({
      number: 42,
      title: "chore: different repo same number",
      author: "other-repo",
    });
    expect(notes.has("ccc")).toBe(false);
    expect(notes.has("ddd")).toBe(false);
  });

  test("skips querying when every commit already has title and author recorded", async () => {
    const { database, findMany } = fakeDatabase([]);

    const notes = await pipelineNotes(
      database,
      [{ sourceRevision: "aaa", repositoryId: 1, pipelineNumber: 7 }],
      new Map([["aaa", { title: "already captured", author: "jerred" }]]),
    );

    expect(findMany).not.toHaveBeenCalled();
    expect(notes.size).toBe(0);
  });
});
