import { describe, expect, test } from "vitest";
import {
  activityGroupLabel,
  buildLiveMapUrl,
  formatActiveRatio,
  formatAdvancementTab,
  formatArenaLabel,
  formatBounceCategory,
  formatEndReason,
  formatCombatKind,
  formatCount,
  formatCredits,
  formatCrystals,
  formatDateTime,
  formatDistanceKm,
  formatDurationMs,
  formatHours,
  formatInt,
  formatKdr,
  formatMinutes,
  formatModeLabel,
  formatPercent,
  formatPing,
  formatPlatform,
  formatRelativeTime,
  formatShardOutcome,
  formatStarRating,
  formatTitleIdentifier,
  formatTrackLevel,
  formatWorldLabel,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { buildAvatarDescriptor } from "./player-head.tsx";
import { formatMinecraftTime, formatMoonPhase } from "./format-minecraft.ts";

describe("duration and numeric formatters", () => {
  test("formats millisecond durations across seconds, minutes, hours, and days", () => {
    expect(formatDurationMs(0)).toBe("0m");
    expect(formatDurationMs(45_000)).toBe("45s");
    expect(formatDurationMs(5 * 60_000)).toBe("5m");
    expect(formatDurationMs(5 * 60_000 + 12_000)).toBe("5m 12s");
    expect(formatDurationMs(3 * 3_600_000 + 25 * 60_000)).toBe("3h 25m");
    expect(formatDurationMs(72 * 3_600_000)).toBe("3d");
    expect(formatDurationMs(50 * 3_600_000)).toBe("2d 2h");
  });

  test("formats hours, minutes, percentages, ping, and K/D ratios", () => {
    expect(formatHours(0)).toBe("0.0h");
    expect(formatHours(0.05)).toBe("3m");
    expect(formatHours(14.26)).toBe("14.3h");
    expect(formatHours(245.4)).toBe("245h");

    expect(formatMinutes(0.5)).toBe("30s");
    expect(formatMinutes(42)).toBe("42m");
    expect(formatMinutes(125)).toBe("2h 5m");

    expect(formatInt(12_450)).toBe("12,450");
    expect(formatPercent(66.66, 1)).toBe("66.7%");
    expect(formatActiveRatio(30, 60)).toBe(50);
    expect(formatActiveRatio(10, 0)).toBe(0);

    expect(formatPing(null)).toBe("—");
    expect(formatPing(38)).toBe("38 ms");

    expect(formatKdr(12, 0)).toBe("12.00");
    expect(formatKdr(9, 4)).toBe("2.25");
  });

  test("formats Storm currencies, track levels, and arena labels", () => {
    expect(formatCrystals(0)).toBe("0 crystals");
    expect(formatCrystals(1)).toBe("1 crystal");
    expect(formatCrystals(12_450)).toBe("12,450 crystals");

    expect(formatCredits(0)).toBe("0 Credits");
    expect(formatCredits(1)).toBe("1 Credit");
    expect(formatCredits(450)).toBe("450 Credits");

    expect(formatTrackLevel(0)).toBe("Unstarted");
    expect(formatTrackLevel(1)).toBe("Level I");
    expect(formatTrackLevel(2)).toBe("Level II");
    expect(formatTrackLevel(3)).toBe("Level III");
    expect(formatTrackLevel(4)).toBe("Level IV");
    expect(formatTrackLevel(5)).toBe("Level V");

    expect(formatArenaLabel("colosseum")).toBe("The Colosseum");
    expect(formatArenaLabel("custom_ring")).toBe("Custom Ring");
  });

  test("normalizes UPPER_SNAKE_CASE combat identifiers while preserving mixed-case Roman numerals", () => {
    expect(formatTitleIdentifier("IRON_SWORD")).toBe("Iron Sword");
    expect(formatTitleIdentifier("IRON_AXE")).toBe("Iron Axe");
    expect(formatTitleIdentifier("ZOMBIE")).toBe("Zombie");
    expect(formatTitleIdentifier("CREEPER")).toBe("Creeper");
    expect(formatTitleIdentifier("WITHER_SKELETON")).toBe("Wither Skeleton");
    expect(formatTitleIdentifier("ENDER_DRAGON")).toBe("Ender Dragon");
    expect(formatTitleIdentifier("woodcutting")).toBe("Woodcutting");
    expect(formatTitleIdentifier("custom_ring")).toBe("Custom Ring");
    expect(formatTitleIdentifier("vip-plus")).toBe("Vip Plus");
    expect(formatTitleIdentifier("Power V Bow")).toBe("Power V Bow");
    expect(formatTitleIdentifier("Sharpness IV Axe")).toBe("Sharpness IV Axe");
    expect(formatTitleIdentifier("")).toBe("");
  });

  test("formats timestamps in Pacific Time and relative elapsed labels", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("2026-07-04T19:30:00Z")).toContain("Jul 4, 2026");
    expect(formatDateTime("2026-07-04T19:30:00Z")).toContain("PT");

    const refNow = Date.parse("2026-07-04T20:00:00Z");
    expect(formatRelativeTime("2026-07-04T19:59:30Z", refNow)).toBe("just now");
    expect(formatRelativeTime("2026-07-04T19:30:00Z", refNow)).toBe("30m ago");
    expect(formatRelativeTime("2026-07-04T15:00:00Z", refNow)).toBe("5h ago");
    expect(formatRelativeTime("2026-07-01T20:00:00Z", refNow)).toBe("3d ago");
  });

  test("maps domain enums and deterministic symmetric Minecraft avatars", () => {
    expect(formatPlatform("java", "26.3")).toBe("Java 26.3");
    expect(formatPlatform("bedrock")).toBe("Bedrock");
    expect(formatPlatform("bedrock", "bedrock")).toBe("Bedrock");
    expect(formatPlatform("bedrock", "1.21.130")).toBe("Bedrock 1.21.130");
    expect(formatWorldLabel("frontier")).toBe("Frontier");
    expect(formatWorldLabel("world")).toBe("Hearthland (Spawn)");
    expect(formatWorldLabel("map2")).toBe("Farreach");
    expect(formatWorldLabel("skylands")).toBe("Skylands");
    expect(formatWorldLabel("rwf")).toBe("Search and Destroy");
    expect(formatModeLabel("rwf")).toBe("Search and Destroy");
    expect(formatModeLabel("arena")).toBe("Mob Arena");
    expect(formatCombatKind("pve_death")).toBe("Killed by Mob");
    expect(formatBounceCategory("allowlist")).toBe("Allowlist");
    expect(formatBounceCategory("config_drop")).toBe("Config Drop");
    expect(formatEndReason("timeout")).toBe("Timed Out");
    expect(formatEndReason("erroneous_state")).toBe("Protocol Error");
    expect(activityGroupLabel("regular")).toBe("Regular");

    const first = buildAvatarDescriptor("069a79f4-44e9-4726-a5be-fca90e38aaf5");
    const second = buildAvatarDescriptor(
      "069a79f4-44e9-4726-a5be-fca90e38aaf5",
    );
    expect(first).toEqual(second);

    const coords = new Set(
      first.activePixels.map(([x, y]) => `${String(x)},${String(y)}`),
    );
    for (const [x, y] of first.activePixels) {
      expect(coords.has(`${String(7 - x)},${String(y)}`)).toBe(true);
    }
  });
});

describe("count and label copy", () => {
  test("pluralises counts with their noun", () => {
    expect(formatCount(1, "player")).toBe("1 player");
    expect(formatCount(0, "player")).toBe("0 players");
    expect(formatCount(1234, "mob kill")).toBe("1,234 mob kills");
    expect(formatCount(1, "match", "matches")).toBe("1 match");
    expect(formatCount(3, "match", "matches")).toBe("3 matches");
  });

  test("collapses a world named after its mode", () => {
    expect(formatWorldMode("rwf", "rwf")).toBe("Search and Destroy");
    expect(formatWorldMode("arena", "arena")).toBe("Mob Arena");
    expect(formatWorldMode("frontier", "survival")).toBe("Frontier · Survival");
  });
});

describe("domain v3 formatters", () => {
  test("formats distances in meters and kilometers", () => {
    expect(formatDistanceKm(0)).toBe("0 m");
    expect(formatDistanceKm(-500)).toBe("0 m");
    expect(formatDistanceKm(45_000)).toBe("450 m");
    expect(formatDistanceKm(100_000)).toBe("1.0 km");
    expect(formatDistanceKm(1_234_567)).toBe("12.3 km");
  });

  test("formats moon phases with wraparound", () => {
    expect(formatMoonPhase(0)).toBe("Full Moon");
    expect(formatMoonPhase(4)).toBe("New Moon");
    expect(formatMoonPhase(7)).toBe("Waxing Gibbous");
    expect(formatMoonPhase(8)).toBe("Full Moon");
    expect(formatMoonPhase(-1)).toBe("Waxing Gibbous");
  });

  test("formats Minecraft day ticks to 12-hour clock", () => {
    expect(formatMinecraftTime(0)).toBe("6:00 AM");
    expect(formatMinecraftTime(6000)).toBe("12:00 PM");
    expect(formatMinecraftTime(12_000)).toBe("6:00 PM");
    expect(formatMinecraftTime(18_000)).toBe("12:00 AM");
    expect(formatMinecraftTime(24_000)).toBe("6:00 AM");
    expect(formatMinecraftTime(-6000)).toBe("12:00 AM");
  });

  test("builds LiveMap perspective URLs", () => {
    expect(buildLiveMapUrl("world", 123.6, -45.2)).toBe(
      "https://livemap.ts-mc.net/#world:124:64:-45:250:0:0:0:0:perspective",
    );
    expect(buildLiveMapUrl("creative", 0, 100, 72.4)).toBe(
      "https://livemap.ts-mc.net/#creative:0:72:100:250:0:0:0:0:perspective",
    );
  });

  test("formats advancement tabs, shard outcomes, and star ratings", () => {
    expect(formatAdvancementTab("a_survival")).toBe("Survival");
    expect(formatAdvancementTab("f_search")).toBe("Search & Destroy");
    expect(formatAdvancementTab("vanilla")).toBe("Vanilla");
    expect(formatAdvancementTab("custom_tab")).toBe("Custom Tab");

    expect(formatShardOutcome("upgraded")).toBe("Forged");
    expect(formatShardOutcome("failed")).toBe("Failed");
    expect(formatShardOutcome("shattered")).toBe("Shattered");
    expect(formatShardOutcome("stabilized")).toBe("Stabilized");

    expect(formatStarRating(0, 0)).toBe("Unrated");
    expect(formatStarRating(4.75, 12)).toBe("4.8 ★ (12)");
    expect(formatStarRating(5, 1250)).toBe("5.0 ★ (1,250)");
  });
});
