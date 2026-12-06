package com.shepherdjerred.thestorm.skills.domain;

import java.util.List;
import java.util.Locale;
import java.util.function.IntFunction;

/** Package-private builder helper for registering perks per skill category. */
final class PerkRegistrar {

  private final List<Entry> entries;

  PerkRegistrar(List<Entry> entries) {
    this.entries = entries;
  }

  void constant(Skill skill, int unlockLevel, PerkMeta meta, IntFunction<String> formatter) {
    entries.add(
        new Entry(new PerkDefinition(skill, PerkKind.CONSTANT, unlockLevel, meta), formatter));
  }

  void spec1(Skill skill, PerkMeta meta, IntFunction<String> formatter) {
    entries.add(
        new Entry(
            new PerkDefinition(
                skill,
                PerkKind.SPECIALIZATION_1,
                PerkKind.SPECIALIZATION_1.defaultUnlockLevel(),
                meta),
            formatter));
  }

  void spec2(Skill skill, PerkMeta meta, IntFunction<String> formatter) {
    entries.add(
        new Entry(
            new PerkDefinition(
                skill,
                PerkKind.SPECIALIZATION_2,
                PerkKind.SPECIALIZATION_2.defaultUnlockLevel(),
                meta),
            formatter));
  }

  static String pct(double fraction, String suffix) {
    return String.format(Locale.ROOT, "%.1f%% %s", fraction * 100.0, suffix);
  }

  static String plusPct(double fraction, String suffix) {
    return String.format(Locale.ROOT, "+%.1f%% %s", fraction * 100.0, suffix);
  }

  static String mult(double multiplier, String suffix) {
    return String.format(Locale.ROOT, "%.2fx %s", multiplier, suffix);
  }

  static String plusVal(double value, String suffix) {
    return String.format(Locale.ROOT, "+%.2f %s", value, suffix);
  }

  record Entry(PerkDefinition definition, IntFunction<String> formatter) {}
}
