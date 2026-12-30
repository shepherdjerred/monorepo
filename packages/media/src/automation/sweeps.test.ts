import { expect, test, vi } from "vitest";
import { createPageRemovalGate } from "./sweeps.ts";

test("createPageRemovalGate uses cached status gates and evaluates at most once per page", async () => {
  const quarantine = vi.fn(() => Promise.resolve(true));
  const quarantineStatus = vi.fn(() => Promise.resolve(false));
  const purge = vi.fn(() => Promise.resolve(true));
  const purgeStatus = vi.fn(() => Promise.resolve(true));

  const check = createPageRemovalGate({
    acquisition: () => Promise.resolve(true),
    sourceCleanup: () => Promise.resolve(true),
    quarantine,
    quarantineStatus,
    purge,
    purgeStatus,
  });

  for (let i = 0; i < 50; i++) {
    await expect(check("available")).resolves.toBe(false);
    await expect(check("quarantined")).resolves.toBe(true);
  }

  expect(quarantine).not.toHaveBeenCalled();
  expect(purge).not.toHaveBeenCalled();
  expect(quarantineStatus).toHaveBeenCalledTimes(1);
  expect(purgeStatus).toHaveBeenCalledTimes(1);
});

test("createPageRemovalGate falls back to quarantine/purge when status gates are absent and still memoizes per page", async () => {
  const quarantine = vi.fn(() => Promise.resolve(true));
  const purge = vi.fn(() => Promise.resolve(false));

  const check = createPageRemovalGate({
    acquisition: () => Promise.resolve(true),
    sourceCleanup: () => Promise.resolve(true),
    quarantine,
    purge,
  });

  for (let i = 0; i < 25; i++) {
    await expect(check("available")).resolves.toBe(true);
  }
  expect(quarantine).toHaveBeenCalledTimes(1);
  expect(purge).not.toHaveBeenCalled();
});
