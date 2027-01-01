import { describe, expect, it } from "vitest";
import { parseTaskPlan } from "#src/cli/task-plan.ts";

const plan = (items: unknown) => JSON.stringify({ title: "Task", items });

describe("parseTaskPlan", () => {
  it("reads commands, logins and a card with an address", () => {
    expect(
      parseTaskPlan(
        plan([
          { run: ["toolkit", "mc", "cmd", "ban Steve"], reason: "threats" },
          { login: "shop.example.com" },
          { site: "https://grafana.example.ts.net/d/1", reason: "a chart" },
          { card: "https://shop.example.com/pay", address: true },
        ]),
      ).items,
    ).toEqual([
      {
        type: "command",
        tool: "mc",
        args: ["cmd", "ban Steve"],
        reason: "threats",
      },
      {
        type: "fill",
        kind: "login",
        site: "https://shop.example.com",
        includeIdentity: false,
      },
      { type: "site", host: "grafana.example.ts.net", reason: "a chart" },
      {
        type: "fill",
        kind: "card",
        site: "https://shop.example.com/pay",
        includeIdentity: true,
      },
    ]);
  });

  it.each([
    ["a tool with no gate", plan([{ run: ["rm", "-rf", "x"] }])],
    ["an unknown key", plan([{ login: "a.example.com", password: "x" }])],
    ["an empty list", plan([])],
    ["text that isn't JSON", "ban Steve"],
  ])("refuses %s", (_name, text) => {
    expect(() => parseTaskPlan(text)).toThrow();
  });
});
