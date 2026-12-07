import { describe, expect, it } from "vitest";
import { resolveBrimRefreshTarget } from "./refresh.ts";

describe("resolveBrimRefreshTarget", () => {
  it("prefers AGENTS_API_URL and AGENTS_SCHEDULER_TOKEN over BRIM_*", () => {
    expect(
      resolveBrimRefreshTarget({
        AGENTS_API_URL: "https://agents.example.test",
        AGENTS_SCHEDULER_TOKEN: "agents-tok",
        BRIM_API_URL: "https://brim.example.test",
        BRIM_SCHEDULER_TOKEN: "brim-tok",
      }),
    ).toEqual({
      origin: "https://agents.example.test",
      token: "agents-tok",
    });
  });

  it("falls back to BRIM_API_URL and BRIM_SCHEDULER_TOKEN when AGENTS_* are unset", () => {
    expect(
      resolveBrimRefreshTarget({
        BRIM_API_URL: "https://brim.example.test",
        BRIM_SCHEDULER_TOKEN: "brim-tok",
      }),
    ).toEqual({
      origin: "https://brim.example.test",
      token: "brim-tok",
    });
  });

  it("throws when neither pair is configured", () => {
    expect(() => resolveBrimRefreshTarget({})).toThrow(
      /Brim archive refresh credentials and service URL are required/u,
    );
  });
});
