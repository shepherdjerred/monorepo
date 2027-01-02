package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.ActionRefusal;
import com.shepherdjerred.thestorm.snd.app.BotActions;
import com.shepherdjerred.thestorm.snd.app.WeaponUse;
import com.shepherdjerred.thestorm.snd.app.view.Point;
import java.util.Optional;
import java.util.UUID;
import java.util.function.BiPredicate;
import java.util.function.Function;
import org.bukkit.Material;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.SpectralArrow;
import org.bukkit.inventory.EquipmentSlot;

/**
 * A bot's attacks under vanilla's own rules, so what it wears and wields decides a fight. A swing
 * waits for the weapon to recharge, as a player's would; a bow draws and shoots at vanilla speed.
 * Search and Destroy's kits, fuses and killstreaks do not exist here and are refused.
 */
final class VanillaActions implements BotActions {

  private static final double REACH = 3.0;
  private static final double CHARGED = 0.9;
  private static final double ARROW_SPEED = 3.0;

  private final Function<UUID, Optional<Player>> fighters;
  private final BiPredicate<UUID, UUID> allies;
  private final Function<UUID, Optional<LivingEntity>> beasts;

  /**
   * @param fighters a living fighter's body
   * @param allies whether two fighters are on one side
   * @param beasts a living creature fighting in the battle
   */
  VanillaActions(
      Function<UUID, Optional<Player>> fighters,
      BiPredicate<UUID, UUID> allies,
      Function<UUID, Optional<LivingEntity>> beasts) {
    this.fighters = fighters;
    this.allies = allies;
    this.beasts = beasts;
  }

  @Override
  public Optional<ActionRefusal> melee(UUID attacker, UUID target) {
    var body = fighters.apply(attacker);
    var victim = fighters.apply(target);
    if (body.isEmpty() || victim.isEmpty()) return Optional.of(ActionRefusal.NOT_ALIVE);
    if (allies.test(attacker, target)) return Optional.of(ActionRefusal.SAME_TEAM);
    return swing(body.orElseThrow(), victim.orElseThrow());
  }

  private static Optional<ActionRefusal> swing(Player attacker, LivingEntity victim) {
    if (attacker.getAttackCooldown() < CHARGED) return Optional.of(ActionRefusal.COOLING_DOWN);
    var eye = attacker.getEyeLocation();
    var contact = victim.getBoundingBox().rayTrace(eye.toVector(), eye.getDirection(), REACH);
    if (contact == null) return Optional.of(ActionRefusal.OUT_OF_REACH);
    if (!attacker.hasLineOfSight(victim)) return Optional.of(ActionRefusal.NO_LINE_OF_SIGHT);
    attacker.swingMainHand();
    attacker.attack(victim);
    return Optional.empty();
  }

  @Override
  public Optional<ActionRefusal> useWeapon(UUID bot, WeaponUse use) {
    var body = fighters.apply(bot);
    if (body.isEmpty()) return Optional.of(ActionRefusal.NOT_ALIVE);
    return useWeapon(body.orElseThrow(), use);
  }

  private static Optional<ActionRefusal> useWeapon(Player body, WeaponUse use) {
    if (body.getInventory().getItemInMainHand().getType() != Material.BOW) {
      return Optional.of(ActionRefusal.NO_BOW);
    }
    switch (use) {
      case START -> {
        if (Quivers.next(body).isEmpty()) return Optional.of(ActionRefusal.NO_BOW);
        body.startUsingItem(EquipmentSlot.HAND);
      }
      case RELEASE -> {
        var drawn = body.hasActiveItem() ? body.getActiveItemUsedTime() : 0;
        body.clearActiveItem();
        loose(body, BodyDriver.force(drawn));
      }
      case CANCEL -> body.clearActiveItem();
    }
    return Optional.empty();
  }

  private static void loose(Player body, double force) {
    if (force < BodyDriver.MIN_FORCE) return;
    var ammunition = Quivers.next(body);
    if (ammunition.isEmpty()) return;
    var shot = ammunition.orElseThrow().asOne();
    var velocity = body.getEyeLocation().getDirection().multiply(force * ARROW_SPEED);
    var spectral = shot.getType() == Material.SPECTRAL_ARROW;
    var arrow = body.launchProjectile(spectral ? SpectralArrow.class : Arrow.class, velocity);
    arrow.setItemStack(shot);
    Quivers.spend(body, shot);
    arrow.setCritical(force >= 1);
    arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
  }

  @Override
  public Optional<ActionRefusal> shootBow(UUID bot, Point direction, double force) {
    return Optional.of(ActionRefusal.NO_BOW);
  }

  @Override
  public Optional<ActionRefusal> consume(UUID bot, int slot) {
    return Optional.of(ActionRefusal.NOTHING_TO_CONSUME);
  }

  @Override
  public Optional<ActionRefusal> clickBomb(UUID bot, String bombId) {
    return Optional.of(ActionRefusal.UNKNOWN_BOMB);
  }

  @Override
  public Optional<ActionRefusal> useRewind(UUID bot) {
    return Optional.of(ActionRefusal.NO_TIME_MACHINE);
  }

  @Override
  public Optional<ActionRefusal> strikeSummon(UUID attacker, UUID summon) {
    var body = fighters.apply(attacker);
    if (body.isEmpty()) return Optional.of(ActionRefusal.NOT_ALIVE);
    var beast = beasts.apply(summon);
    if (beast.isEmpty()) return Optional.of(ActionRefusal.UNKNOWN_SUMMON);
    return swing(body.orElseThrow(), beast.orElseThrow());
  }

  @Override
  public Optional<ActionRefusal> pickKit(UUID bot, String kitId) {
    return Optional.of(ActionRefusal.UNKNOWN_KIT);
  }

  @Override
  public Optional<ActionRefusal> useKit(
      UUID bot, int slot, Optional<UUID> target, Optional<Point> at) {
    return Optional.of(ActionRefusal.NO_KIT_ITEM);
  }

  @Override
  public Optional<ActionRefusal> useStreak(UUID bot) {
    return Optional.of(ActionRefusal.NO_KIT_ITEM);
  }
}
