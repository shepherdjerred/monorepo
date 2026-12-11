package com.shepherdjerred.thestorm.npcs.domain.ambient;

import java.util.List;
import java.util.Map;

/**
 * {@code plugins/TheStorm/npcs-ambience.yml}, parsed strictly by Jackson before cross-checking
 * against loaded NPC content.
 */
public record AmbienceFile(
    double particleRadius,
    double chatterRadius,
    double banterRadius,
    double giftProximityRadius,
    int playerQuietSeconds,
    int barkCooldownMinSeconds,
    int barkCooldownMaxSeconds,
    int banterCooldownMinSeconds,
    int banterCooldownMaxSeconds,
    Map<String, ProfileEntry> profiles,
    Map<String, GiftEntry> gifts,
    List<BanterEntry> banter) {

  public AmbienceFile {
    profiles = Map.copyOf(profiles);
    gifts = Map.copyOf(gifts);
    banter = List.copyOf(banter);
  }

  /** One NPC's ambient particle effect and flavor barks. */
  public record ProfileEntry(String effect, List<String> barks) {
    public ProfileEntry {
      barks = List.copyOf(barks);
    }
  }

  /** One NPC's daily gift drop configuration. */
  public record GiftEntry(
      String actionId,
      String material,
      int amount,
      boolean spontaneous,
      String message,
      String claimedMessage) {}

  /** One nearby two-NPC banter exchange. */
  public record BanterEntry(String first, String second, String firstLine, String secondLine) {}
}
