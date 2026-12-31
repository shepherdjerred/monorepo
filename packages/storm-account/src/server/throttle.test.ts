import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { Throttle, TripThrottle, networksOf } from "./throttle.ts";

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

describe("trips to Discord", () => {
  test("a refused try does not count against the wider networks", () => {
    const trips = new TripThrottle();
    const from = (home: string) => trips.take([home, "street", "town"], 0);
    for (let i = 0; i < 10; i++) expect(from("a")).toBe(true);
    for (let i = 0; i < 50; i++) expect(from("a")).toBe(false);
    for (let i = 0; i < 5; i++) expect(from("b")).toBe(true);
    expect(from("c")).toBe(false);
  });

  test("a try refused in total does not count against its network", () => {
    const trips = new TripThrottle();
    for (let i = 0; i < 30; i++)
      expect(trips.take([`a${String(i)}`], 0)).toBe(true);
    for (let i = 0; i < 50; i++) expect(trips.take(["b"], 0)).toBe(false);
    for (let i = 0; i < 10; i++) expect(trips.take(["b"], 60)).toBe(true);
  });

  test("refused tries from one /48 do not make it forget anyone", () => {
    const trips = new TripThrottle();
    for (let i = 0; i < 10; i++)
      expect(trips.take(["192.0.2.7"], 0)).toBe(true);
    for (let i = 0; i < 6100; i++)
      trips.take([`home ${String(i)}`, `street ${String(i % 256)}`, "town"], 0);
    // There is room in total again, but this address has only one more try.
    expect(trips.take(["192.0.2.7"], 10)).toBe(true);
    expect(trips.take(["192.0.2.7"], 10)).toBe(false);
  });
});

function take(throttle: Throttle, caller: string, at: number): boolean {
  const allowed = throttle.allows(caller, at);
  if (allowed) throttle.record(caller, at);
  return allowed;
}

describe("the limit", () => {
  test("gives each caller a burst, then one more as time passes", () => {
    const throttle = new Throttle({ burst: 2, seconds: 10, maxCallers: 9 });
    const tryAt = (at: number) => take(throttle, "a", at);
    expect([tryAt(0), tryAt(0), tryAt(0), tryAt(9)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([tryAt(10), tryAt(10)]).toEqual([true, false]);
    expect([tryAt(40), tryAt(40), tryAt(40)]).toEqual([true, true, false]);
    expect(take(throttle, "b", 40)).toBe(true);
  });

  test("forgets callers who are done, and never holds more than it may", () => {
    const throttle = new Throttle({ burst: 2, seconds: 10, maxCallers: 3 });
    for (const caller of ["a", "b", "c", "d", "e"]) take(throttle, caller, 0);
    expect(throttle.size).toBe(3);
    take(throttle, "f", 10);
    expect(throttle.size).toBe(1);
  });
});
