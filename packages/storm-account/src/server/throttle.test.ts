import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { NetworkThrottle, Throttle, networksOf } from "./throttle.ts";

describe("the networks a request came from", () => {
  const app = new Hono().get("/", (c) => c.json(networksOf(c)));

  test.each([
    ["192.0.2.7", ["192.0.2.7"]],
    [
      "2001:db8:1:1234:3:4:5:6",
      ["2001:db8:1:1234", "2001:db8:1:12", "2001:db8:1"],
    ],
    ["2001:0DB8:0001:0002::9", ["2001:db8:1:2", "2001:db8:1:0", "2001:db8:1"]],
    ["2001:db8::9", ["2001:db8:0:0", "2001:db8:0:0", "2001:db8:0"]],
    ["::1", ["0:0:0:0", "0:0:0:0", "0:0:0"]],
    ["fe80::1%made-up", ["unknown"]],
    ["192.0.2.7, 192.0.2.8", ["unknown"]],
    ["", ["unknown"]],
  ])("reads %s as %j", async (address, networks) => {
    const response = await app.request("/", {
      headers: { "cf-connecting-ip": address },
    });
    expect(await response.json()).toEqual(networks);
  });

  test("ignores headers that a visitor can set", async () => {
    const response = await app.request("/", {
      headers: { "x-forwarded-for": "192.0.2.7", "x-real-ip": "192.0.2.7" },
    });
    expect(await response.json()).toEqual(["unknown"]);
  });
});

test("a try that one network refuses does not count against the wider ones", () => {
  const throttle = new NetworkThrottle();
  const from = (home: string) => throttle.take([home, "street", "town"], 0);
  for (let i = 0; i < 10; i++) expect(from("a")).toBe(true);
  for (let i = 0; i < 50; i++) expect(from("a")).toBe(false);
  for (let i = 0; i < 5; i++) expect(from("b")).toBe(true);
  expect(from("c")).toBe(false);
});

describe("the limit", () => {
  test("gives each caller a burst, then one more as time passes", () => {
    const throttle = new Throttle({ burst: 2, seconds: 10, maxCallers: 9 });
    const take = (at: number) => throttle.take("a", at);
    expect([take(0), take(0), take(0), take(9)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([take(10), take(10)]).toEqual([true, false]);
    expect([take(40), take(40), take(40)]).toEqual([true, true, false]);
    expect(throttle.take("b", 40)).toBe(true);
  });

  test("forgets callers who are done, and never holds more than it may", () => {
    const throttle = new Throttle({ burst: 2, seconds: 10, maxCallers: 3 });
    for (const caller of ["a", "b", "c", "d", "e"]) throttle.take(caller, 0);
    expect(throttle.size).toBe(3);
    throttle.take("f", 10);
    expect(throttle.size).toBe(1);
  });

  test("does not forget a caller for trying again while refused", () => {
    const throttle = new Throttle({ burst: 1, seconds: 100, maxCallers: 2 });
    expect(throttle.take("a", 0)).toBe(true);
    throttle.take("b", 0);
    expect(throttle.take("a", 1)).toBe(false);
    throttle.take("c", 1);
    expect(throttle.take("a", 2)).toBe(false);
  });
});
