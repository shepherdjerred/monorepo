package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import java.util.Optional;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.jspecify.annotations.Nullable;

/** Routes Paper input and combat events into a Colosseum {@link GameRunner}'s Care Packages. */
final class CarePackageListener implements Listener {

  private final Arenas arenas;
  private final Keys keys;

  CarePackageListener(Arenas arenas, Keys keys) {
    this.arenas = arenas;
    this.keys = keys;
  }

  @EventHandler(priority = EventPriority.HIGH)
  void onUseCrate(PlayerInteractEvent event) {
    if (event.getHand() != EquipmentSlot.HAND) {
      return;
    }
    var action = event.getAction();
    if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) {
      return;
    }
    var item = event.getItem();
    if (item == null || !keys.isCarePackage(item)) {
      return;
    }
    var player = event.getPlayer();
    runnerOf(player)
        .filter(runner -> runner.isFighter(player.getUniqueId()))
        .ifPresent(runner -> {
          event.setCancelled(true);
          runner.carePackages().open(player);
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void onClick(InventoryClickEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) {
      return;
    }
    var top = event.getView().getTopInventory();
    runnerOf(player)
        .filter(runner -> runner.carePackages().isMenu(top))
        .ifPresent(runner -> {
          event.setCancelled(true);
          if (event.getClickedInventory() != null
              && event.getClickedInventory().equals(top)
              && claims(event.getClick())) {
            runner.carePackages().click(player, top, event.getRawSlot());
          }
        });
  }

  /**
   * Any deliberate click claims a choice, shift-clicks included; drops, double-clicks and creative
   * clones never do. Inventory movement is cancelled either way.
   */
  static boolean claims(ClickType click) {
    return switch (click) {
      case DOUBLE_CLICK, DROP, CONTROL_DROP, CREATIVE, UNKNOWN -> false;
      default -> true;
    };
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void onDrag(InventoryDragEvent event) {
    if (!(event.getWhoClicked() instanceof Player player)) {
      return;
    }
    var top = event.getView().getTopInventory();
    runnerOf(player)
        .filter(runner -> runner.carePackages().isMenu(top))
        .ifPresent(_ -> event.setCancelled(true));
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.MONITOR)
  void onShoot(EntityShootBowEvent event) {
    if (!(event.getEntity() instanceof Player player)
        || !(event.getProjectile() instanceof Arrow arrow)
        || event.getForce() < 0.9f) {
      return;
    }
    runnerOf(player)
        .filter(runner -> runner.isFighter(player.getUniqueId()))
        .ifPresent(
            runner -> runner.carePackages().combat().markFullChargeArrow(arrow.getUniqueId()));
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onDamageByEntity(EntityDamageByEntityEvent event) {
    if (event.getEntity() instanceof Player victim) {
      handleFighterHit(event, victim);
      return;
    }
    if (event.getEntity() instanceof LivingEntity target) {
      handleMobHit(event, target);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onGeneralDamage(EntityDamageEvent event) {
    if (!(event.getEntity() instanceof Player player)) {
      return;
    }
    var runner = runnerOf(player).filter(r -> r.isFighter(player.getUniqueId()));
    if (runner.isEmpty()) {
      return;
    }
    var state = runner.orElseThrow().carePackages().state(player.getUniqueId());
    if (event.getCause() == EntityDamageEvent.DamageCause.FALL) {
      if (runner
          .orElseThrow()
          .carePackages()
          .combat()
          .onFallDamage(player, player.getFallDistance(), state)) {
        event.setCancelled(true);
      }
      return;
    }
    if (!(event instanceof EntityDamageByEntityEvent)
        && runner
            .orElseThrow()
            .carePackages()
            .combat()
            .onFighterDamaged(
                new CarePackageCombat.HitTaken(player, null, event.getFinalDamage(), false),
                state)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onMobDeath(EntityDeathEvent event) {
    var entity = event.getEntity();
    var killer = entity.getKiller();
    if (killer == null) {
      return;
    }
    runnerOf(killer)
        .filter(
            runner -> runner.isFighter(killer.getUniqueId()) && runner.world().isWaveMob(entity))
        .ifPresent(runner -> {
          runner.counter().count(tally -> tally.killed(killer.getUniqueId()));
          var state = runner.carePackages().state(killer.getUniqueId());
          runner.carePackages().combat().onMobKilled(killer, entity.getLocation(), state);
        });
  }

  private void handleMobHit(EntityDamageByEntityEvent event, LivingEntity target) {
    var attacker = attackerPlayer(event.getDamager());
    if (attacker.isEmpty()) {
      return;
    }
    var player = attacker.orElseThrow();
    var runner = runnerOf(player).filter(r -> r.isFighter(player.getUniqueId()));
    if (runner.isEmpty() || !runner.orElseThrow().world().isWaveMob(target)) {
      return;
    }
    var state = runner.orElseThrow().carePackages().state(player.getUniqueId());
    var melee = event.getDamager() instanceof Player;
    if (!melee) {
      var rangedBonus = rangedMultiplier(state);
      if (rangedBonus != 1.0) {
        event.setDamage(event.getDamage() * rangedBonus);
      }
    }
    var arrowId = event.getDamager() instanceof Arrow arrow ? arrow.getUniqueId() : null;
    runner
        .orElseThrow()
        .carePackages()
        .combat()
        .onAttackMob(
            new CarePackageCombat.Attack(
                player,
                target,
                new CarePackageCombat.Strike(event.getFinalDamage(), melee, arrowId)),
            state);
  }

  private void handleFighterHit(EntityDamageByEntityEvent event, Player victim) {
    var runner = runnerOf(victim).filter(r -> r.isFighter(victim.getUniqueId()));
    if (runner.isEmpty()) {
      return;
    }
    var state = runner.orElseThrow().carePackages().state(victim.getUniqueId());
    if (state.has(CarePackagePerk.OMINOUS_WAGER)) {
      event.setDamage(event.getDamage() * 1.15);
    }
    var attacker = livingAttacker(event.getDamager());
    var blocked = victim.isBlocking() && event.getFinalDamage() == 0;
    if (runner
        .orElseThrow()
        .carePackages()
        .combat()
        .onFighterDamaged(
            new CarePackageCombat.HitTaken(victim, attacker, event.getFinalDamage(), blocked),
            state)) {
      event.setCancelled(true);
    }
  }

  private static double rangedMultiplier(
      com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState state) {
    var mult = 1.0;
    if (state.has(CarePackagePerk.VEX_FORM)) {
      mult += 0.45;
    }
    if (state.has(CarePackagePerk.OMINOUS_WAGER)) {
      mult += 0.30;
    }
    if (state.has(CarePackagePerk.NETHERITE_CRUCIBLE)) {
      mult += 0.50;
    }
    return mult;
  }

  private Optional<GameRunner> runnerOf(Player player) {
    return arenas
        .of(player.getUniqueId())
        .filter(GameRunner.class::isInstance)
        .map(GameRunner.class::cast);
  }

  private static Optional<Player> attackerPlayer(Entity damager) {
    return switch (damager) {
      case Player player -> Optional.of(player);
      case Projectile projectile when projectile.getShooter() instanceof Player shooter ->
          Optional.of(shooter);
      default -> Optional.empty();
    };
  }

  private static @Nullable LivingEntity livingAttacker(Entity damager) {
    return switch (damager) {
      case LivingEntity living -> living;
      case Projectile projectile when projectile.getShooter() instanceof LivingEntity shooter ->
          shooter;
      default -> null;
    };
  }
}
