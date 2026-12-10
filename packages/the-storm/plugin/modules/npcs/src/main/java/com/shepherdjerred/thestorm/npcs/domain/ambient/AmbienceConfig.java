package com.shepherdjerred.thestorm.npcs.domain.ambient;

import java.util.List;
import java.util.Map;

/** Validated ambient life settings, profiles, daily gifts, and banter exchanges. */
public record AmbienceConfig(
    double particleRadius,
    double chatterRadius,
    double banterRadius,
    double giftProximityRadius,
    int playerQuietSeconds,
    int barkCooldownMinSeconds,
    int barkCooldownMaxSeconds,
    int banterCooldownMinSeconds,
    int banterCooldownMaxSeconds,
    Map<String, Profile> profiles,
    Map<String, Gift> gifts,
    List<Banter> banter) {

  public AmbienceConfig {
    profiles = Map.copyOf(profiles);
    gifts = Map.copyOf(gifts);
    banter = List.copyOf(banter);
  }

  /** An empty ambience configuration for isolated tests. */
  public static AmbienceConfig empty() {
    return new AmbienceConfig(
        16.0, 12.0, 7.0, 5.0, 25, 120, 240, 180, 300, Map.of(), Map.of(), List.of());
  }

  /** One NPC's validated particle effect and flavor barks. */
  public record Profile(AmbientEffect effect, List<String> barks) {
    public Profile {
      barks = List.copyOf(barks);
    }
  }

  /** One NPC's validated daily gift drop. */
  public record Gift(
      String npcId,
      String actionId,
      String material,
      int amount,
      boolean spontaneous,
      String message,
      String claimedMessage) {}

  /** One validated nearby NPC-to-NPC banter exchange. */
  public record Banter(String first, String second, String firstLine, String secondLine) {}
}
