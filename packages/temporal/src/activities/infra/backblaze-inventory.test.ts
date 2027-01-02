import { expect, test, vi } from "vitest";
import { backupSource, scanBackblazeVersions } from "./backblaze-inventory.ts";

const neverYield = () => false;
const archived = { Key: "crypt/git-backups/test", LastModified: new Date(0) };

test("counts every byte once across a split key and its delete markers", async () => {
  const first = await scanBackblazeVersions(
    vi.fn().mockResolvedValue({
      Versions: [{ ...archived, IsLatest: true, Size: 8 }],
      IsTruncated: true,
      NextKeyMarker: archived.Key,
      NextVersionIdMarker: "v1",
    }),
    vi.fn(),
    () => true,
  );
  const last = await scanBackblazeVersions(
    vi.fn().mockResolvedValue({
      Versions: [
        { ...archived, IsLatest: true, Size: 6 },
        { ...archived, Key: "hidden", IsLatest: true, Size: 3 },
      ],
      DeleteMarkers: [{ Key: "hidden", IsLatest: true }],
    }),
    vi.fn(),
    neverYield,
    first,
  );
  expect(last.counts).toEqual({
    currentBytes: 8,
    historicalBytes: 9,
    currentVersions: 1,
    historicalVersions: 2,
  });
});

test("resumes after a failed page and counts only completed versions", async () => {
  const checkpoint = vi.fn();
  const first = vi
    .fn()
    .mockResolvedValueOnce({
      Versions: [
        { ...archived, Size: 30, IsLatest: true },
        { ...archived, Size: 5, IsLatest: false },
      ],
      DeleteMarkers: [{ IsLatest: true }],
      IsTruncated: true,
      NextKeyMarker: "test-key",
      NextVersionIdMarker: "test-version",
    })
    .mockRejectedValueOnce(new Error("interrupted"));
  await expect(
    scanBackblazeVersions(first, checkpoint, neverYield),
  ).rejects.toThrow("interrupted");
  expect(checkpoint).toHaveBeenCalledTimes(1);
  const previous = checkpoint.mock.calls[0]?.[0];
  const resume = vi.fn().mockResolvedValue({
    Versions: [{ ...archived, Size: 7, IsLatest: false }],
  });
  await expect(
    scanBackblazeVersions(resume, checkpoint, neverYield, previous),
  ).resolves.toEqual({
    breakdown: {
      asOf: expect.any(Number),
      sources: { git: { current: 30, historical: 12, uploaded: 0 } },
    },
    counts: {
      currentBytes: 30,
      currentVersions: 1,
      historicalBytes: 12,
      historicalVersions: 2,
    },
  });
  expect(resume).toHaveBeenCalledWith({
    key: "test-key",
    version: "test-version",
  });
});

test("yields to the shared worker after a page when the time budget expires", async () => {
  const first = vi.fn().mockResolvedValue({
    Versions: [{ ...archived, Size: 20, IsLatest: true }],
    IsTruncated: true,
    NextKeyMarker: "next-key",
    NextVersionIdMarker: "next-version",
  });
  const checkpoint = await scanBackblazeVersions(first, vi.fn(), () => true);
  expect(first).toHaveBeenCalledTimes(1);
  expect(checkpoint.cursor).toEqual({
    key: "next-key",
    version: "next-version",
  });

  const second = vi.fn().mockResolvedValue({
    Versions: [{ ...archived, Size: 2, IsLatest: false }],
    IsTruncated: false,
  });
  await expect(
    scanBackblazeVersions(second, vi.fn(), neverYield, checkpoint),
  ).resolves.toEqual({
    breakdown: {
      asOf: checkpoint.breakdown?.asOf,
      sources: { git: { current: 20, historical: 2, uploaded: 0 } },
    },
    counts: {
      currentBytes: 20,
      currentVersions: 1,
      historicalBytes: 2,
      historicalVersions: 1,
    },
  });
  expect(second).toHaveBeenCalledWith(checkpoint.cursor);
});

test("limits the number of free-flowing pages in one activity", async () => {
  let pageNumber = 0;
  const next = vi.fn(() => {
    pageNumber++;
    return Promise.resolve({
      IsTruncated: true,
      NextKeyMarker: "key-" + String(pageNumber),
      NextVersionIdMarker: "version",
      Versions: [{ ...archived, Size: 1, IsLatest: true }],
      $metadata: {},
    });
  });
  const result = await scanBackblazeVersions(next, vi.fn(), neverYield);
  expect(next).toHaveBeenCalledTimes(64);
  expect(result.cursor?.key).toBe("key-64");
  expect(result.counts.currentBytes).toBe(64);
});

test("rejects a listing that repeats its cursor", async () => {
  const page = vi.fn().mockResolvedValue({
    IsTruncated: true,
    NextKeyMarker: "test-key",
    NextVersionIdMarker: "test-version",
  });
  await expect(
    scanBackblazeVersions(page, vi.fn(), neverYield),
  ).rejects.toThrow("did not advance");
  expect(page).toHaveBeenCalledTimes(2);
});

test("attributes only exact prefixes and never exposes object names", () => {
  expect(
    [
      "crypt/delivery-artifacts/sites/a.tar.bin",
      "crypt/delivery-artifacts/sites/a/.rclone_temp_multipart_1",
      "delivery-artifacts/sites/a.tar",
      "crypt/delivery-artifacts/sites-archive/a.tar",
      "crypt/scout-prod/a",
      "crypt/scout-beta/b",
      "crypt/scout-prod-old/a",
      "zfspv-age/a",
      "torvalds/backups/1",
    ].map((key) => backupSource(key)),
  ).toEqual([
    "sites",
    "sites-staging",
    "sites-legacy",
    "delivery",
    "scout",
    "scout",
    "other",
    "zfs",
    "catalog",
  ]);
});

test("restarts legacy checkpoints and fixes the upload window across retries", async () => {
  const page = vi.fn().mockResolvedValue({
    IsTruncated: true,
    NextKeyMarker: "next",
    NextVersionIdMarker: "id",
    Versions: [{ ...archived, Size: 2, IsLatest: true }],
  });
  const first = await scanBackblazeVersions(page, vi.fn(), () => true, {
    cursor: { key: "old", version: "v" },
    counts: {
      currentBytes: 8,
      historicalBytes: 0,
      currentVersions: 1,
      historicalVersions: 0,
    },
  });
  expect(page).toHaveBeenCalledWith(undefined);
  const asOf = first.breakdown?.asOf;
  if (asOf === undefined) throw new Error("Missing cutoff");
  const last = await scanBackblazeVersions(
    vi.fn().mockResolvedValue({
      Versions: [0, 86_399_999, 86_400_000, -1].map((age) => ({
        ...archived,
        IsLatest: false,
        Size: 3,
        LastModified: new Date(asOf - age),
      })),
    }),
    vi.fn(),
    neverYield,
    first,
  );
  expect(last.breakdown?.sources.git).toEqual({
    current: 2,
    historical: 12,
    uploaded: 6,
  });
  expect(first.breakdown?.sources.git?.historical).toBe(0);
});
