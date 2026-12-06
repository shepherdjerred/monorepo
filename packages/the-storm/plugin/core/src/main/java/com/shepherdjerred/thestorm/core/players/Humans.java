package com.shepherdjerred.thestorm.core.players;

import org.bukkit.entity.Player;

/** Citizens player bodies cannot satisfy human presence or receive human join rewards. */
public final class Humans {
  private static final int CITIZENS_NPC_UUID_VERSION = 2;

  private Humans() {}

  public static boolean isHuman(Player player) {
    return !player.hasMetadata("NPC")
        && player.getUniqueId().version() != CITIZENS_NPC_UUID_VERSION;
  }
}
