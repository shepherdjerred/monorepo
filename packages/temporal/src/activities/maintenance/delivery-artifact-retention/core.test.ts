import { describe, expect, test } from "vitest";
import {
  deleteRetentionBatch,
  planRetention,
  type RetentionDependencies,
} from "./core.ts";
import { archiveKey, FakeRetention, retentionPolicy } from "./test-fixtures.ts";

const batchOf = (fake: FakeRetention) => [...fake.objects.values()];

const failure = () => Promise.reject(new Error("unreadable"));

describe("planRetention", () => {
  test("offers Delivery the whole paged bucket and selects what it frees", async () => {
    const fake = new FakeRetention(5);
    fake.pageSize = 2;
    fake.retained.add(archiveKey(2));
    const plan = await planRetention(false, fake.dependencies());
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ scope: "inventory" });
    expect(fake.requests[0]?.objects).toHaveLength(5);
    expect(plan).toMatchObject({
      mode: "delete",
      candidates: { objects: 4, bytes: 40 },
    });
    expect(plan.selected.map(({ key }) => key)).toEqual(
      [1, 3, 4, 5].map((n) => archiveKey(n)),
    );
  });

  test.each([
    ["objects", { maxDeletes: 3 }, 3],
    ["bytes", { maxDeleteBytes: 25 }, 2],
    ["a first object over the byte cap", { maxDeleteBytes: 9 }, 0],
  ])("caps the selection by %s", async (_name, caps, selected) => {
    const fake = new FakeRetention(5);
    fake.policy = retentionPolicy(caps);
    const plan = await planRetention(false, fake.dependencies());
    expect(plan.selected).toHaveLength(selected);
    expect(plan.candidates.objects).toBe(5);
  });

  test("dryRun reports even when the flag deletes", async () => {
    const plan = await planRetention(true, new FakeRetention(1).dependencies());
    expect(plan.mode).toBe("report");
  });

  test("a blocked decision selects nothing", async () => {
    const fake = new FakeRetention(3);
    fake.blocked = ["Unknown object key (1): x"];
    const plan = await planRetention(false, fake.dependencies());
    expect(plan.blocked).toEqual(fake.blocked);
    expect(plan.selected).toEqual([]);
  });

  test("an unreadable, looping, duplicated or empty listing never reaches Delivery", async () => {
    const page = {
      objects: batchOf(new FakeRetention(1)),
      nextToken: undefined,
    };
    const lists: [string, () => ReturnType<FakeRetention["list"]>][] = [
      ["S3 is down", () => Promise.reject(new Error("S3 is down"))],
      [
        "repeated a page",
        () => Promise.resolve({ objects: [], nextToken: "same" }),
      ],
      [
        "twice",
        () =>
          Promise.resolve({
            objects: [...page.objects, ...page.objects],
            nextToken: undefined,
          }),
      ],
      [
        "is empty",
        () => Promise.resolve({ objects: [], nextToken: undefined }),
      ],
    ];
    for (const [message, list] of lists) {
      const fake = new FakeRetention(1);
      fake.list = list;
      await expect(planRetention(false, fake.dependencies())).rejects.toThrow(
        message,
      );
      expect(fake.requests).toEqual([]);
    }
  });
});

describe("deleteRetentionBatch", () => {
  test("re-checks references and objects, then deletes the batch once", async () => {
    const fake = new FakeRetention(3);
    const result = await deleteRetentionBatch(
      batchOf(fake),
      fake.dependencies(),
    );
    expect(result).toEqual({ objects: 3, bytes: 30 });
    expect(fake.requests).toMatchObject([{ scope: "recheck" }]);
    expect(fake.deleteCalls).toHaveLength(3);
    expect(fake.objects.size).toBe(0);
  });

  test("listing milliseconds do not count as a change", async () => {
    const fake = new FakeRetention(1);
    const batch = batchOf(fake).map((object) => ({
      ...object,
      lastModified: object.lastModified.replace(".000Z", ".400Z"),
    }));
    await expect(
      deleteRetentionBatch(batch, fake.dependencies()),
    ).resolves.toEqual({ objects: 1, bytes: 10 });
  });

  test.each<[string, string, boolean, (fake: FakeRetention) => void]>([
    [
      "an object referenced since the listing",
      "Delivery now retains",
      false,
      (fake) => fake.retained.add(archiveKey(2)),
    ],
    [
      "a recheck Delivery refuses",
      "Delivery refused the recheck",
      true,
      (fake) => {
        fake.blocked = ["Registered digest differs from its key (1): x"];
      },
    ],
    [
      "an archive a publisher refreshed",
      "changed since it was listed",
      false,
      (fake) => {
        fake.update(2, { lastModified: new Date().toISOString() });
      },
    ],
    [
      "different bytes",
      "changed since it was listed",
      false,
      (fake) => {
        fake.update(2, { etag: '"other"' });
      },
    ],
    [
      "a different size",
      "changed since it was listed",
      false,
      (fake) => {
        fake.update(2, { size: 11 });
      },
    ],
    [
      "the mode flag set back to report",
      "the mode flag left delete",
      false,
      (fake) => {
        fake.policy = retentionPolicy({ mode: "report" });
      },
    ],
  ])(
    "%s deletes nothing in the batch",
    async (_name, reason, failed, change) => {
      const fake = new FakeRetention(3);
      const batch = batchOf(fake);
      fake.beforeRecheck = () => {
        change(fake);
      };
      const result = await deleteRetentionBatch(batch, fake.dependencies());
      expect(result).toMatchObject({
        objects: 0,
        bytes: 0,
        stopped: { reason: expect.stringContaining(reason), failed },
      });
      expect(fake.deleteCalls).toEqual([]);
      expect(fake.objects.size).toBe(3);
    },
  );

  test("any read error deletes nothing in the batch", async () => {
    const broken: ((fake: FakeRetention) => Partial<RetentionDependencies>)[] =
      [
        () => ({ evaluate: failure }),
        () => ({ policy: failure }),
        (fake) => {
          const read = fake.head.bind(fake);
          fake.head = (key) => (key === archiveKey(3) ? failure() : read(key));
          return {};
        },
        () => ({ signal: AbortSignal.abort(new Error("unreadable")) }),
      ];
    for (const breakIt of broken) {
      const fake = new FakeRetention(3);
      await expect(
        deleteRetentionBatch(batchOf(fake), fake.dependencies(breakIt(fake))),
      ).rejects.toThrow("unreadable");
      expect(fake.deleteCalls).toEqual([]);
    }
  });

  test("an archive refreshed after the last read survives and stops the run", async () => {
    const fake = new FakeRetention(3);
    fake.beforeDelete = (key) => {
      if (key === archiveKey(2)) fake.update(2, { etag: '"refreshed-1"' });
    };
    const result = await deleteRetentionBatch(
      batchOf(fake),
      fake.dependencies(),
    );
    expect(result).toMatchObject({
      objects: 1,
      stopped: { failed: false, reason: expect.stringContaining("no longer") },
    });
    expect([...fake.objects.keys()]).toEqual([archiveKey(2), archiveKey(3)]);
  });

  test("a partial delete counts only confirmed objects and stops the run", async () => {
    const fake = new FakeRetention(3);
    fake.refuseDelete.add(archiveKey(3));
    const result = await deleteRetentionBatch(
      batchOf(fake),
      fake.dependencies(),
    );
    expect(result).toMatchObject({
      objects: 2,
      bytes: 20,
      stopped: { failed: true, reason: expect.stringContaining("2 of 3") },
    });
  });
});
