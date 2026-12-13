package com.shepherdjerred.thestorm.discord.app;

import java.util.HashSet;
import java.util.Map;

/** Names for cosmetic roles the bridge owns. Rank keys are LuckPerms group names. */
public record DiscordRoleConfig(String linked, String townPrefix, Map<String, String> ranks) {
  public DiscordRoleConfig {
    roleName(linked);
    if (townPrefix.isBlank()
        || townPrefix.length() > 32
        || townPrefix.codePoints().anyMatch(Character::isISOControl)) {
      throw new IllegalArgumentException("Invalid Discord town role prefix");
    }
    ranks = Map.copyOf(ranks);
    var names = new HashSet<String>();
    names.add(linked);
    for (var rank : ranks.entrySet()) {
      if (!rank.getKey().matches("[a-z0-9_-]+")) {
        throw new IllegalArgumentException("Invalid LuckPerms group in Discord role configuration");
      }
      roleName(rank.getValue());
      if (!names.add(rank.getValue()) || rank.getValue().startsWith(townPrefix)) {
        throw new IllegalArgumentException(
            "Discord linked, rank, and town roles need distinct names");
      }
    }
    if (linked.startsWith(townPrefix)) {
      throw new IllegalArgumentException("Discord linked role cannot use the town role prefix");
    }
  }

  private static void roleName(String name) {
    if (name.isBlank()
        || name.length() > 100
        || name.codePoints().anyMatch(Character::isISOControl)) {
      throw new IllegalArgumentException("Invalid configured Discord role name");
    }
  }
}
