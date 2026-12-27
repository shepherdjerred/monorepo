import { describe, expect, it } from "vitest";
import {
  ExperimentIdentifierSchema,
  ExperimentRefSchema,
  formatExperimentIdentifier,
  parseExperimentIdentifier,
} from "./contract.ts";

describe("experiment identifiers", () => {
  it("formats positive integers as EXP-N", () => {
    expect(formatExperimentIdentifier(1)).toBe("EXP-1");
    expect(formatExperimentIdentifier(42)).toBe("EXP-42");
  });

  it("parses EXP-N case-insensitively and rejects invalid forms", () => {
    expect(parseExperimentIdentifier("EXP-1")).toBe(1);
    expect(parseExperimentIdentifier("exp-14")).toBe(14);
    expect(parseExperimentIdentifier(" Exp-99 ")).toBe(99);
    expect(parseExperimentIdentifier("EXP-0")).toBeNull();
    expect(parseExperimentIdentifier("EXP-01")).toBeNull();
    expect(parseExperimentIdentifier("EXP--1")).toBeNull();
    expect(parseExperimentIdentifier("EXP-2147483648")).toBeNull();
    expect(parseExperimentIdentifier("ERR-1")).toBeNull();
    expect(parseExperimentIdentifier("14")).toBeNull();
  });

  it("validates canonical ExperimentIdentifierSchema", () => {
    expect(ExperimentIdentifierSchema.safeParse("EXP-14").success).toBe(true);
    expect(ExperimentIdentifierSchema.safeParse("exp-14").success).toBe(false);
    expect(ExperimentIdentifierSchema.safeParse("EXP-0").success).toBe(false);
  });

  it("accepts and normalizes EXP-N, exp-N, and UUID in ExperimentRefSchema", () => {
    const uuid = "00000000-0000-4000-8000-00000000000A";
    expect(ExperimentRefSchema.parse("EXP-14")).toBe("EXP-14");
    expect(ExperimentRefSchema.parse(" exp-14 ")).toBe("EXP-14");
    expect(ExperimentRefSchema.parse(uuid)).toBe(uuid.toLowerCase());
    expect(ExperimentRefSchema.safeParse("nope").success).toBe(false);
    expect(ExperimentRefSchema.safeParse("EXP-0").success).toBe(false);
  });
});
