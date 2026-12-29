import { expect, test, vi } from "vitest";
import { scanBackblazeVersions } from "./backblaze-inventory.ts";

const neverYield = () => false;

test("resumes after a failed page and counts only completed versions", async () => {
  const checkpoint = vi.fn();
  const first = vi
    .fn()
    .mockResolvedValueOnce({
      Versions: [
        { Size: 30, IsLatest: true },
        { Size: 5, IsLatest: false },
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
    Versions: [{ Size: 7, IsLatest: false }],
  });
  await expect(
    scanBackblazeVersions(resume, checkpoint, neverYield, previous),
  ).resolves.toEqual({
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
    Versions: [{ Size: 20, IsLatest: true }],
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
    Versions: [{ Size: 2, IsLatest: false }],
    IsTruncated: false,
  });
  await expect(
    scanBackblazeVersions(second, vi.fn(), neverYield, checkpoint),
  ).resolves.toEqual({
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
      Versions: [{ Size: 1, IsLatest: true }],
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
