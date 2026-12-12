package com.shepherdjerred.thestorm.advancements.domain;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Cross-skill and distinct-spell milestones. */
public final class BreadthMilestones {
  private BreadthMilestones() {}

  public static List<String> skills(Map<String, Integer> levels) {
    var out = new ArrayList<String>();
    var fifty = levels.values().stream().filter(level -> level >= 50).count();
    var twoFifty = levels.values().stream().filter(level -> level >= 250).count();
    for (var count : new int[] {5, 10, 20}) {
      if (fifty >= count) out.add("c_skills/breadth/50_" + count);
    }
    if (twoFifty >= 5) out.add("c_skills/breadth/250_5");
    return List.copyOf(out);
  }

  public static List<String> spells(int count) {
    var out = new ArrayList<String>();
    for (var threshold : new int[] {5, 20, 50}) {
      if (count >= threshold) out.add("d_spells/variety/" + threshold);
    }
    return List.copyOf(out);
  }

  public static List<String> foci(int count) {
    var out = new ArrayList<String>();
    for (var threshold : new int[] {5, 20}) {
      if (count >= threshold) out.add("d_spells/foci/" + threshold);
    }
    return List.copyOf(out);
  }
}
