package com.shepherdjerred.thestorm.reset.domain;

import java.util.Set;
import java.util.UUID;

/**
 * {@code plugins/TheStorm/reset.yml}, owned by the repository.
 *
 * @param alwaysAllowed accounts that may run {@code /reset} without the {@code thestorm.reset}
 *     permission. A reset erases the target's LuckPerms user data, so a permission grant alone does
 *     not survive a self-reset.
 */
public record ResetConfig(Set<UUID> alwaysAllowed) {

  public ResetConfig {
    alwaysAllowed = Set.copyOf(alwaysAllowed);
  }

  /** Whether {@code actor} may run {@code /reset}. */
  public boolean allows(ResetActor actor) {
    return switch (actor) {
      case ResetActor.NonPlayer _ -> true;
      case ResetActor.Player(var id, var hasPermission) ->
          hasPermission || alwaysAllowed.contains(id);
    };
  }
}
