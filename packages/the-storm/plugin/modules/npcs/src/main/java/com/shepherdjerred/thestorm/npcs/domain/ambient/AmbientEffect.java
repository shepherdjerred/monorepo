package com.shepherdjerred.thestorm.npcs.domain.ambient;

import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/** Subtle ambient particle effects emitted around living NPCs. */
public enum AmbientEffect {
  NONE,
  OVEN_SMOKE,
  FORGE_SPARKS,
  ARCANE_RUNES,
  BREWING_WISPS,
  SEA_SPRAY,
  HARVEST_MOTES,
  ARENA_GLINT,
  HOOF_DUST;

  /** The content spelling, such as {@code oven_smoke}. */
  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  public static Optional<AmbientEffect> byId(String id) {
    return Arrays.stream(values()).filter(effect -> effect.id().equals(id)).findFirst();
  }
}
