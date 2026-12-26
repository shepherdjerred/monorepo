package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.NpcNames;
import com.shepherdjerred.thestorm.messages.domain.DeathCause;
import com.shepherdjerred.thestorm.messages.domain.DeathFacts;
import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Weapon;
import com.shepherdjerred.thestorm.messages.domain.Killer;
import com.shepherdjerred.thestorm.messages.domain.Placeholder;
import java.util.EnumMap;
import java.util.Map;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import org.bukkit.World;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.FallingBlock;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Trident;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * The facts used by the catalog and their Adventure display names come from the same observation.
 */
record DeathSnapshot(DeathFacts facts, Map<Placeholder, Component> names) {
  static DeathSnapshot capture(
      Player victim, DamageSource source, Optional<RecentAttacks.Attack> recent, NpcNames npcs) {
    var names = new EnumMap<Placeholder, Component>(Placeholder.class);
    names.put(Placeholder.PLAYER, victim.name());
    var actor = source.getCausingEntity();
    boolean self = actor != null && victim.getUniqueId().equals(actor.getUniqueId());
    var killer = killer(actor, self, names, npcs);
    var key = source.getDamageType().key().asString();
    var cause =
        DeathCause.fromDamageType(key)
            .orElseThrow(() -> new IllegalStateException("unmapped damage type: " + key));
    var prior =
        recent.filter(
            ignored -> killer instanceof Killer.None && !self && DeathFacts.sequenceHazard(cause));
    prior.ifPresent(attack -> names.put(Placeholder.KILLER, attack.name()));
    var weapon =
        killer instanceof Killer.Player && actor instanceof Player player
            ? weapon(source, player, cause, names)
            : Weapon.UNKNOWN;
    return new DeathSnapshot(
        new DeathFacts(
            key,
            killer,
            dimension(victim.getWorld()),
            block(source),
            weapon,
            self,
            prior.map(RecentAttacks.Attack::sequence)),
        Map.copyOf(names));
  }

  private static Killer killer(
      @Nullable Entity actor, boolean self, Map<Placeholder, Component> names, NpcNames npcs) {
    if (self || !(actor instanceof LivingEntity living)) {
      return new Killer.None();
    }
    var npc = npcs.nameOf(living);
    names.put(Placeholder.KILLER, npc.orElseGet(living::name));
    if (npc.isPresent()) {
      return new Killer.Npc();
    }
    return living instanceof Player
        ? new Killer.Player()
        : new Killer.Mob(living.getType().key().value());
  }

  private static Weapon weapon(
      DamageSource source, Player player, DeathCause cause, Map<Placeholder, Component> names) {
    ItemStack item;
    if (source.getDirectEntity() instanceof Trident trident) {
      item = trident.getItemStack();
    } else if (source.getDirectEntity() instanceof AbstractArrow arrow) {
      item = arrow.getWeapon();
    } else if (player.equals(source.getDirectEntity())
        && (cause == DeathCause.MELEE || cause == DeathCause.MACE_SMASH)) {
      item = player.getInventory().getItemInMainHand();
      if (item.isEmpty()) {
        return Weapon.UNARMED;
      }
    } else {
      return Weapon.UNKNOWN;
    }
    if (item == null || item.isEmpty()) {
      return Weapon.UNKNOWN;
    }
    var custom = item.getItemMeta().customName();
    names.put(Placeholder.WEAPON, custom == null ? item.effectiveName() : custom);
    return custom == null ? Weapon.OTHER : Weapon.NAMED;
  }

  private static String dimension(World world) {
    return switch (world.getEnvironment()) {
      case NORMAL -> "overworld";
      case NETHER -> "nether";
      case THE_END -> "end";
      case CUSTOM -> "other";
    };
  }

  private static Optional<String> block(DamageSource source) {
    if (!(source.getDirectEntity() instanceof FallingBlock block)) {
      return Optional.empty();
    }
    var material = block.getBlockData().getMaterial();
    return Optional.of(
        switch (material) {
          case ANVIL, CHIPPED_ANVIL, DAMAGED_ANVIL -> "anvil";
          default -> material.key().value();
        });
  }
}
