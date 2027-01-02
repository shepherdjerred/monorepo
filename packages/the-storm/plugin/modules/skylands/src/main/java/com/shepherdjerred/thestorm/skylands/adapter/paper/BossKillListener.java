package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.core.players.CombatSource;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.stream.Stream;
import org.bukkit.NamespacedKey;
import org.bukkit.Statistic;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.EnderCrystal;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.entity.Wither;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.persistence.PersistentDataType;

/**
 * Credits everyone who helped defeat the Wither or the Ender Dragon. Helping is hurting the boss,
 * also through a pet, an explosive or a bed, or breaking a crystal that heals the dragon. Helpers
 * are saved with the boss, so a restart or a logout during the fight loses nobody. The game itself
 * counts only the last blow, and that count credits kills made before this listener existed.
 */
public final class BossKillListener implements Listener {
  /** Saved with the boss: the ids of the players who have helped so far. */
  static final NamespacedKey HELPERS = new NamespacedKey("thestorm", "boss_helpers");

  /** How far away a player can be from a bed or respawn anchor they set off. */
  private static final double REACH = 6;

  private final BiConsumer<UUID, EntryBoss> credit;

  public BossKillListener(BiConsumer<UUID, EntryBoss> credit) {
    this.credit = credit;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void join(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    if (player.getStatistic(Statistic.KILL_ENTITY, EntityType.WITHER) > 0) {
      credit.accept(player.getUniqueId(), EntryBoss.WITHER);
    }
    if (player.getStatistic(Statistic.KILL_ENTITY, EntityType.ENDER_DRAGON) > 0) {
      credit.accept(player.getUniqueId(), EntryBoss.ENDER_DRAGON);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void damage(EntityDamageEvent event) {
    var boss = fought(event.getEntity());
    if (boss.isEmpty()) return;
    var helpers = behind(event).filter(Humans::isHuman).map(Player::getUniqueId).toList();
    if (!helpers.isEmpty()) remember(boss.orElseThrow(), helpers);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void death(EntityDeathEvent event) {
    var entity = event.getEntity();
    var boss = bossOf(entity);
    if (boss.isEmpty()) return;
    var helpers = new LinkedHashSet<>(helpers(entity));
    var killer = entity.getKiller();
    if (killer != null && Humans.isHuman(killer)) helpers.add(killer.getUniqueId().toString());
    helpers.forEach(helper -> credit.accept(UUID.fromString(helper), boss.orElseThrow()));
  }

  /** The boss whose fight {@code hurt} belongs to: itself, or the dragon a crystal heals. */
  private static Optional<LivingEntity> fought(Entity hurt) {
    if (hurt instanceof EnderCrystal) {
      return Optional.ofNullable(hurt.getWorld().getEnderDragonBattle())
          .flatMap(battle -> Optional.ofNullable(battle.getEnderDragon()));
    }
    return hurt instanceof LivingEntity living && bossOf(living).isPresent()
        ? Optional.of(living)
        : Optional.empty();
  }

  private static Optional<EntryBoss> bossOf(LivingEntity entity) {
    return switch (entity) {
      case Wither _ -> Optional.of(EntryBoss.WITHER);
      case EnderDragon _ -> Optional.of(EntryBoss.ENDER_DRAGON);
      default -> Optional.empty();
    };
  }

  private static Stream<Player> behind(EntityDamageEvent event) {
    var source = event.getDamageSource();
    if (source.getDamageType().equals(DamageType.BAD_RESPAWN_POINT)) return besides(source);
    return CombatSource.attacker(event).stream()
        .map(attacker ->
            attacker instanceof Tameable pet && pet.getOwner() instanceof Player owner
                ? owner
                : attacker)
        .filter(Player.class::isInstance)
        .map(Player.class::cast);
  }

  /** The game does not say who set off a bed or an anchor, so everyone within reach of it did. */
  private static Stream<Player> besides(DamageSource source) {
    var place = source.getDamageLocation();
    return place == null || place.getWorld() == null
        ? Stream.empty()
        : place.getWorld().getNearbyPlayers(place, REACH).stream();
  }

  private static void remember(LivingEntity boss, List<UUID> players) {
    var known = helpers(boss);
    var all = new LinkedHashSet<>(known);
    players.forEach(player -> all.add(player.toString()));
    if (all.size() == known.size()) return;
    boss.getPersistentDataContainer()
        .set(HELPERS, PersistentDataType.LIST.strings(), List.copyOf(all));
  }

  private static List<String> helpers(LivingEntity boss) {
    return boss.getPersistentDataContainer()
        .getOrDefault(HELPERS, PersistentDataType.LIST.strings(), List.of());
  }
}
