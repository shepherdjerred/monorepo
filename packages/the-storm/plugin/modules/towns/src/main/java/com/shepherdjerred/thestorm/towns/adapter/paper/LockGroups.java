package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import org.bukkit.entity.Player;

/** Permission groups a lock is shared with. */
final class LockGroups {

  private LockGroups() {}

  /** True when {@code player} belongs to a group {@code lock} trusts. */
  static boolean includes(Player player, Lock lock) {
    for (var group : lock.options().groups()) {
      var node = "thestorm.towns.lock.group." + group;
      if (player.isPermissionSet(node) && player.hasPermission(node)) {
        return true;
      }
    }
    return false;
  }
}
