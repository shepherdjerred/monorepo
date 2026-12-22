package com.shepherdjerred.thestorm.spells.domain.config;

/** Seasonal event-exclusive spell settings records (kept separate from the core settings file). */
public sealed interface SeasonalSpellSettings extends SpellSettings.Extension {

  /**
   * Snowglobe: a shimmering dome of falling snow around where the caster stands for {@code
   * durationSeconds}. Hostile monsters inside within {@code radius} are slowed at {@code
   * slownessAmplifier}; the caster and allies inside are cleared of fire and frost and gain
   * Regeneration I for {@code regenSeconds}.
   */
  public record Snowglobe(
      double radius, int durationSeconds, int slownessAmplifier, int regenSeconds)
      implements SeasonalSpellSettings {
    public Snowglobe {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, 60);
      Checks.between("slownessAmplifier", slownessAmplifier, 0, 4);
      Checks.between("regenSeconds", regenSeconds, 1, 30);
    }
  }

  /**
   * Hearthglow: a warm Vigil Wisp floats where the caster stands for {@code durationSeconds},
   * lighting open air if permitted, clearing frost and pulsing Regeneration I for {@code
   * regenSeconds} on the caster and allies within {@code radius}, and gently pushing hostile
   * monsters back at {@code pushStrength} blocks per tick.
   */
  public record Hearthglow(
      double radius, int durationSeconds, int regenSeconds, double pushStrength)
      implements SeasonalSpellSettings {
    public Hearthglow {
      Checks.between("radius", radius, 1, 16);
      Checks.between("durationSeconds", durationSeconds, 1, Checks.MAX_SECONDS);
      Checks.between("regenSeconds", regenSeconds, 1, 15);
      Checks.between("pushStrength", pushStrength, 0.1, 2);
    }
  }
}
