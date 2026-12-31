import type { ActivityGroup } from "@shepherdjerred/storm-stats/shared/contract.ts";

export function activityGroupPillClass(group: ActivityGroup): string {
  switch (group) {
    case "regular":
      return "pill pill-group pill-regular";
    case "active":
      return "pill pill-group pill-active";
    case "irregular":
      return "pill pill-group pill-irregular";
    case "inactive":
      return "pill pill-group pill-inactive";
  }
}
