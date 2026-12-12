package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.tracks.app.Track;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permissible;
import org.bukkit.persistence.PersistentDataType;

/**
 * Reads a player's Spellcaster tier from track permissions and discoveries from player data.
 * Previously granted learned permissions are still recognized.
 */
final class Access {

  /** Gives, takes and rebinds any spell item; lists every spell. */
  static final String ADMIN = "thestorm.spells.admin";

  private Access() {}

  /** The player's Spellcaster level, 0 (untrained) to 5. */
  static int tier(Permissible player) {
    for (var level = Track.MAX_LEVEL; level >= 1; level--) {
      if (player.hasPermission(Track.SPELLCASTER.permission(level))) {
        return level;
      }
    }
    return 0;
  }

  static boolean learned(Player player, SpellKind spell) {
    return player.getPersistentDataContainer().has(discoveryKey(spell), PersistentDataType.BOOLEAN)
        || player.hasPermission(SpellScrolls.learnedPermission(spell.id()));
  }

  static void learn(Player player, SpellKind spell) {
    player.getPersistentDataContainer().set(discoveryKey(spell), PersistentDataType.BOOLEAN, true);
  }

  private static NamespacedKey discoveryKey(SpellKind spell) {
    return new NamespacedKey("thestorm", "learned_spells/" + spell.id());
  }
}
