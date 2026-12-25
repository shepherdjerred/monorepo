import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => vi.fn());
vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: () => ({ name: "flag", get: flag }),
}));
import { hiddenConsoleIds } from "#infrastructure/digest-flag";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("hiddenConsoleIds", () => {
  it("hides Agents with the flag on, and by default", async () => {
    flag.mockResolvedValue({ value: true });
    expect(await hiddenConsoleIds()).toEqual(["agents"]);
    flag.mockResolvedValue(undefined);
    expect(await hiddenConsoleIds()).toEqual(["agents"]);
  });

  it("hides nothing with the flag off", async () => {
    flag.mockResolvedValue({ value: false });
    expect(await hiddenConsoleIds()).toEqual([]);
  });
});
