package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mechanics.app.Gatekeeper;
import com.shepherdjerred.thestorm.mechanics.domain.config.MechanicsConfig;
import com.shepherdjerred.thestorm.mechanics.domain.sign.Feature;
import com.shepherdjerred.thestorm.mechanics.domain.structure.StructureProblem;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.World;
import org.bukkit.block.Sign;
import org.bukkit.entity.Player;

/**
 * What every listener shares.
 *
 * @param config the parsed {@code mechanics.yml}
 * @param gatekeeper feature switches and track levels
 * @param signs mechanism sign data
 * @param guard land protection
 * @param scheduler main-thread scheduling
 * @param sealedWorlds worlds the mechanisms stay out of
 */
record Kit(
    MechanicsConfig config,
    Gatekeeper gatekeeper,
    Signs signs,
    Guard guard,
    Scheduler scheduler,
    SealedWorlds sealedWorlds,
    BlockChanges changes,
    com.shepherdjerred.thestorm.mechanics.app.MechanicActions actions) {

  /**
   * What a player is told about a mechanism sign with no recorded creator, such as a CraftBook sign
   * from the old world. Editing the sign runs creation again, which records its creator.
   */
  static final String NOT_SET_UP = new StructureProblem.NotBound().message();

  /** Whether no mechanism may work in {@code world}, because a minigame sealed it. */
  boolean sealed(World world) {
    return sealedWorlds.isSealed(world);
  }

  /** Whether {@code player} may use {@code feature}'s sign, telling them why not. */
  Optional<UUID> admit(Player player, Feature feature, Sign sign) {
    var refusal = gatekeeper.mayUse(feature, player::hasPermission);
    if (refusal.isPresent()) {
      Replies.error(player, feature, refusal.orElseThrow());
      return Optional.empty();
    }
    // An unsigned imported sign can act with the current user's existing land rights.
    // It does not acquire creator ownership merely because somebody clicked it.
    return Optional.of(
        signs
            .owner(sign)
            .or(() ->
                feature == Feature.ELEVATOR
                    ? guard.automationActor(sign.getBlock())
                    : Optional.empty())
            .orElseGet(player::getUniqueId));
  }
}
