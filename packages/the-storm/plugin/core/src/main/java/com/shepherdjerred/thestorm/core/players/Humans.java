package com.shepherdjerred.thestorm.core.players;

import java.util.UUID;
import org.bukkit.entity.Player;

/** Citizens player bodies cannot satisfy human presence or receive human join rewards. */
public final class Humans {
  private static final int RFC4122_VARIANT = 2;
  private static final int CITIZENS_NPC_UUID_VERSION = 2;

  private Humans() {}

  public static boolean isHuman(Player player) {
    if (player.hasMetadata("NPC")) {
      return false;
    }
    var uuid = player.getUniqueId();
    return !isCitizensNpcUuid(uuid) || isRegisteredOnlinePlayer(player, uuid);
  }

  private static boolean isCitizensNpcUuid(UUID uuid) {
    return uuid.version() == CITIZENS_NPC_UUID_VERSION && uuid.variant() == RFC4122_VARIANT;
  }

  private static boolean isRegisteredOnlinePlayer(Player player, UUID uuid) {
    var server = player.getServer();
    return server != null && server.getPlayer(uuid) != null;
  }
}
