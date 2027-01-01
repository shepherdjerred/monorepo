package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import org.bukkit.entity.Player;

/**
 * Who quests act on: players in any ordinary world. Sealed worlds and arenas lend players a
 * temporary inventory that is thrown away on the way out, so a reward given there would be lost and
 * a hand-in would take borrowed items; both wait until the player is back.
 */
final class QuestPresence {

  private final SealedWorlds sealed;
  private final Services services;

  QuestPresence(SealedWorlds sealed, Services services) {
    this.sealed = sealed;
    this.services = services;
  }

  boolean allowsTravel(org.bukkit.Location destination) {
    return !sealed.isSealed(destination);
  }

  com.shepherdjerred.thestorm.core.snapshot.PlayerSessions sessions() {
    return sealed.sessions();
  }

  boolean takesPart(Player player) {
    // The arena module may be off, or enable after quests, so it is looked up each time.
    return !sealed.sessions().occupied(player.getUniqueId())
        && !sealed.isSealed(player.getWorld())
        && services
            .find(ArenaPresence.class)
            .flatMap(arenas -> arenas.arenaOf(player.getUniqueId()))
            .isEmpty();
  }
}
