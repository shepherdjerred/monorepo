package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.ArenaSessions.Duel;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import org.bukkit.NamespacedKey;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/**
 * Only a synchronous spell prepared and paid for in the same life may cross the arena's no-harm
 * rule. A delayed hit, an aura tick, and a summon never have this casting scope.
 */
final class DuelMagic {
  static final NamespacedKey ARENA_ITEM = new NamespacedKey("thestorm", "arena_item");

  static boolean copied(ItemStack item) {
    return Boolean.TRUE.equals(
        item.getPersistentDataContainer().get(ARENA_ITEM, PersistentDataType.BOOLEAN));
  }

  boolean discovery(org.bukkit.entity.Player player) {
    return player.getGameMode() == org.bukkit.GameMode.SURVIVAL
        && !participating(player.getUniqueId())
        && services.find(com.shepherdjerred.thestorm.core.world.SealedWorlds.class).stream()
            .noneMatch(sealed ->
                sealed.isSealed(player.getWorld())
                    || sealed.sessions().occupied(player.getUniqueId()));
  }

  private record Cast(UUID player, Duel life) {}

  private final ScopedValue<Cast> casting = ScopedValue.newInstance();
  private final Services services;

  DuelMagic(Services services) {
    this.services = services;
  }

  Optional<Duel> life(UUID player) {
    return services.find(ArenaSessions.class).flatMap(sessions -> sessions.duel(player));
  }

  void cast(UUID player, SpellKind spell) {
    services
        .find(ArenaSessions.class)
        .ifPresent(sessions -> sessions.combatAction(player, true, spell.name()));
  }

  boolean participating(UUID player) {
    return life(player).isPresent();
  }

  /** Instant blows, cleanses and team potions only. No summons, projectiles or world edits. */
  static boolean allowed(Duel life, SpellKind kind) {
    return life.fighting()
        && life.spells()
        && switch (kind) {
          case SPARK,
              CRIPPLE,
              FORCEPUSH,
              THUNDERCLAP,
              CHAINLIGHTNING,
              DRAINLIFE,
              SHATTER,
              CLEANSE,
              RALLY,
              LIFEBLOOM ->
              true;
          default -> false;
        };
  }

  <T> T during(UUID player, Optional<Duel> life, Supplier<T> work) {
    if (life.isEmpty()) return work.get();
    return ScopedValue.where(casting, new Cast(player, life.orElseThrow())).call(work::get);
  }

  boolean permits(UUID caster, UUID target, boolean beneficial) {
    if (!casting.isBound()) return false;
    var cast = casting.get();
    if (!cast.player().equals(caster) || life(caster).filter(cast.life()::equals).isEmpty())
      return false;
    return services
        .find(ArenaSessions.class)
        .filter(sessions ->
            beneficial
                ? caster.equals(target) || sessions.allies(caster, target)
                : sessions.canHit(caster, target))
        .isPresent();
  }
}
