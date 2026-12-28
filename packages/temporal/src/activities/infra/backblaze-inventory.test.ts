import { expect, test, vi } from "vitest";
import { scanBackblazeVersions } from "./backblaze-inventory.ts";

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
  await expect(scanBackblazeVersions(first, checkpoint)).rejects.toThrow(
    "interrupted",
  );
  expect(checkpoint).toHaveBeenCalledTimes(1);
  const previous = checkpoint.mock.calls[0]?.[0];
  const resume = vi.fn().mockResolvedValue({
    Versions: [{ Size: 7, IsLatest: false }],
  });
  await expect(
    scanBackblazeVersions(resume, checkpoint, previous),
  ).resolves.toEqual({
    currentBytes: 30,
    currentVersions: 1,
    historicalBytes: 12,
    historicalVersions: 2,
  });
  expect(resume).toHaveBeenCalledWith({
    key: "test-key",
    version: "test-version",
  });
});

test("rejects a listing that repeats its cursor", async () => {
  const page = vi.fn().mockResolvedValue({
    IsTruncated: true,
    NextKeyMarker: "test-key",
    NextVersionIdMarker: "test-version",
  });
  await expect(scanBackblazeVersions(page, vi.fn())).rejects.toThrow(
    "did not advance",
  );
  expect(page).toHaveBeenCalledTimes(2);
});
