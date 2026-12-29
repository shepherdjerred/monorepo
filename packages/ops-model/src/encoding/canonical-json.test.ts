import { describe, expect, test } from "vitest";
import { canonicalJson } from "./canonical-json.ts";

describe("canonicalJson", () => {
  test("serializes primitives", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(true)).toBe("true");
    expect(canonicalJson(false)).toBe("false");
    expect(canonicalJson(0)).toBe("0");
    expect(canonicalJson(-0)).toBe("0");
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson(-3.14)).toBe("-3.14");
    expect(canonicalJson("")).toBe('""');
    expect(canonicalJson('hello "world"\n')).toBe(
      String.raw`"hello \"world\"\n"`,
    );
  });

  test("orders mixed-case ASCII keys by UTF-16 code unit, not localeCompare", () => {
    // In UTF-16 code-unit order: "A"(65) < "Z"(90) < "_"(95) < "a"(97) < "z"(122).
    // localeCompare("en-US") would interleave "a" before "B" and "_" before "A".
    const input = {
      z: 1,
      a: 2,
      _: 3,
      Z: 4,
      A: 5,
      aB: 6,
      aa: 7,
      a_: 8,
    };
    expect(canonicalJson(input)).toBe(
      '{"A":5,"Z":4,"_":3,"a":2,"aB":6,"a_":8,"aa":7,"z":1}',
    );
  });

  test("matches RFC 8785 Section 3.2.3 UTF-16 code-unit sorting vector", () => {
    // RFC 8785 Section 3.2.3 sorting example:
    // "\r" (0x000D) < "1" (0x0031) < "\u{0080}" (0x0080) < "\u{00F6}" (0x00F6)
    // < "\u{20AC}" (0x20AC) < "\u{1F600}" (surrogate 0xD83D 0xDE00) < "\u{FB33}" (0xFB33)
    const input = {
      "\u{20AC}": "Euro Sign",
      "\r": "Carriage Return",
      "1": "One",
      "\u{0080}": "Control",
      "\u{FB33}": "Hebrew Letter Dalet With Dagesh",
      "\u{1F600}": "Emoji: Grinning Face",
      "\u{00F6}": "Latin Small Letter O With Diaeresis",
    };
    expect(canonicalJson(input)).toBe(
      String.raw`{"\r":"Carriage Return","1":"One","` +
        "\u{0080}" +
        '":"Control","' +
        "\u{00F6}" +
        '":"Latin Small Letter O With Diaeresis","' +
        "\u{20AC}" +
        '":"Euro Sign","' +
        "\u{1F600}" +
        '":"Emoji: Grinning Face","' +
        "\u{FB33}" +
        '":"Hebrew Letter Dalet With Dagesh"}',
    );
  });

  test("drops undefined object properties and converts undefined array items to null", () => {
    expect(
      canonicalJson({
        b: [{ z: 1, a: undefined, m: 2 }, undefined, null],
        a: undefined,
        c: null,
      }),
    ).toBe('{"b":[{"m":2,"z":1},null,null],"c":null}');
  });

  test("serializes sparse array holes as null matching JSON.stringify", () => {
    const sparse: unknown[] = [1];
    sparse[2] = 3;
    expect(1 in sparse).toBe(false);
    expect(canonicalJson(sparse)).toBe("[1,null,3]");
    expect(canonicalJson(sparse)).toBe(JSON.stringify(sparse));

    const emptySlots: unknown[] = [];
    emptySlots.length = 2;
    expect(0 in emptySlots).toBe(false);
    expect(1 in emptySlots).toBe(false);
    expect(canonicalJson(emptySlots)).toBe("[null,null]");
    expect(canonicalJson(emptySlots)).toBe(JSON.stringify(emptySlots));

    const nested: unknown[] = [{ b: 2, a: 1 }];
    nested[2] = sparse;
    expect(canonicalJson({ list: nested })).toBe(
      '{"list":[{"a":1,"b":2},null,[1,null,3]]}',
    );
  });

  test("normalizes -0 to 0 in nested structures", () => {
    expect(canonicalJson({ negZero: -0, list: [-0, 0, -1] })).toBe(
      '{"list":[0,0,-1],"negZero":0}',
    );
  });

  test("preserves array order while sorting nested objects", () => {
    expect(canonicalJson([{ b: 1, a: 2 }, { d: 3, c: 4 }, [3, 1, 2]])).toBe(
      '[{"a":2,"b":1},{"c":4,"d":3},[3,1,2]]',
    );
  });

  test("honors toJSON() such as Date instances", () => {
    const date = new Date("2026-01-02T03:04:05.678Z");
    expect(canonicalJson({ b: date, a: 1 })).toBe(
      '{"a":1,"b":"2026-01-02T03:04:05.678Z"}',
    );
  });

  test("rejects non-finite numbers and unsupported value types", () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson(Number.NEGATIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson({ x: Number.NaN })).toThrow(TypeError);
    expect(() => canonicalJson([Number.POSITIVE_INFINITY])).toThrow(TypeError);
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson(1n)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
    expect(() => canonicalJson(Symbol("s"))).toThrow(TypeError);
  });

  test("rejects circular object and array references", () => {
    const cyclicObject: Record<string, unknown> = { a: 1 };
    cyclicObject["self"] = cyclicObject;
    expect(() => canonicalJson(cyclicObject)).toThrow(TypeError);

    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    expect(() => canonicalJson(cyclicArray)).toThrow(TypeError);

    // Shared non-circular references (DAG) are allowed.
    const shared = { b: 2, a: 1 };
    expect(canonicalJson({ second: shared, first: shared })).toBe(
      '{"first":{"a":1,"b":2},"second":{"a":1,"b":2}}',
    );
  });

  test("is permutation-invariant and idempotent across randomly shuffled nested objects", () => {
    // Deterministic PRNG (LCG) so tests are reproducible.
    let state = 159_259_420;
    const nextRand = (): number => {
      state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return state / 4_294_967_296;
    };

    const shuffle = <T>(items: readonly T[]): T[] => {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(nextRand() * (i + 1));
        const current = copy[i];
        const target = copy[j];
        if (current !== undefined && target !== undefined) {
          copy[i] = target;
          copy[j] = current;
        }
      }
      return copy;
    };

    const shuffleKeys = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.map((item) => shuffleKeys(item));
      }
      if (value !== null && typeof value === "object") {
        return Object.fromEntries(
          shuffle(Object.entries(value)).map(([k, v]) => [k, shuffleKeys(v)]),
        );
      }
      return value;
    };

    const sample = {
      Z_key: { b: 1, A: 2, _: 3, a: [true, false, null, -0] },
      a_key: [
        { "\u{FB33}": 1, "\u{1F600}": 2, "\u{20AC}": 3, "1": 4, "\r": 5 },
        { nested: { z: "z", Z: "Z", a: "a", A: "A", dropped: undefined } },
      ],
      _under: "value",
      A_key: 123.456,
    };

    const expected = canonicalJson(sample);
    // Idempotence: re-parsing and re-serializing yields identical bytes.
    expect(canonicalJson(JSON.parse(expected))).toBe(expected);

    for (let trial = 0; trial < 50; trial += 1) {
      const permuted = shuffleKeys(sample);
      expect(canonicalJson(permuted)).toBe(expected);
    }
  });
});
